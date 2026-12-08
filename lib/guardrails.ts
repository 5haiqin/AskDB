/**
 * Layer 1 of the SQL defences: decides, before anything reaches the database,
 * whether a statement is a single harmless read.
 *
 * Two independent readings of the text have to agree. A strict tokenizer that
 * follows PostgreSQL's quoting rules checks statements, comments, commands and
 * function calls. A SQL parser then checks the structure and every table used.
 * Anything either one cannot understand is rejected.
 */
import sqlParser from "node-sql-parser/build/postgresql";
import { TABLES } from "@/lib/format";

export const MAX_ROWS = 100;
const MAX_SQL_LENGTH = 4000;

export type GuardrailRule =
  | "write_or_admin_command"
  | "multiple_statements"
  | "sql_comment"
  | "system_catalog"
  | "forbidden_function"
  | "row_lock"
  | "recursive_query"
  | "not_a_select"
  | "unreadable_sql"
  | "unsafe_limit"
  | "unknown_table"
  | "unsupported_function";

export type GuardrailResult =
  | { ok: true; sql: string }
  /** `security` blocks are final. `repairable` ones are mistakes the model may fix. */
  | { ok: false; kind: "security" | "repairable"; rule: GuardrailRule; reason: string };

type Token = {
  kind: "word" | "quoted" | "string" | "number" | "symbol";
  text: string;
  value: string;
  start: number;
  end: number;
};

class Rejection extends Error {
  constructor(
    readonly kind: "security" | "repairable",
    readonly rule: GuardrailRule,
    reason: string,
  ) {
    super(reason);
  }
}

const deny = (rule: GuardrailRule, reason: string) => new Rejection("security", rule, reason);
const retry = (rule: GuardrailRule, reason: string) => new Rejection("repairable", rule, reason);

const words = (list: string) => new Set(list.trim().split(/\s+/));

const COMMANDS = words(`
  drop delete update insert alter truncate grant revoke create copy execute merge call do vacuum
  analyze reindex cluster lock listen notify unlisten set reset begin commit rollback savepoint
  prepare deallocate declare discard refresh comment into explain load checkpoint reassign
`);

const CATALOG_WORDS = words(`
  information_schema current_user session_user current_role current_catalog current_schema user
  regclass regproc regprocedure regtype regrole regnamespace regoper regoperator regconfig
  regdictionary regcollation
`);

const FORBIDDEN_FUNCTIONS = words(`
  set_config current_setting dblink dblink_exec lo_import lo_export lo_create lo_unlink lo_get
  lo_put query_to_xml table_to_xml schema_to_xml database_to_xml cursor_to_xml version
  current_database inet_server_addr inet_server_port inet_client_addr txid_current nextval setval
`);

const ALLOWED_FUNCTIONS = words(`
  count sum avg min max round ceil ceiling floor abs trunc mod power sqrt ln log exp sign div
  coalesce nullif greatest least cast extract date_trunc date_part to_char to_date to_timestamp
  make_date age now date lower upper initcap trim btrim ltrim rtrim length char_length concat
  concat_ws substring substr left right replace split_part position strpos format
  row_number rank dense_rank percent_rank cume_dist ntile lag lead first_value last_value
  nth_value percentile_cont percentile_disc mode stddev stddev_pop stddev_samp variance var_pop
  var_samp corr regr_slope string_agg array_agg bool_and bool_or every generate_series
  array_length unnest width_bucket
`);

/** Words that may sit directly before "(" without being a function call. */
const SYNTAX_BEFORE_PAREN = words(`
  select from where and or not in exists as over filter on join with values union intersect except
  all any some array case when then else using by within group order having is between like ilike
  distinct row lateral materialized rollup cube grouping sets limit offset window partition
  numeric decimal varchar char character varying timestamp time interval float
`);

const isWordStart = (char: string) => /[A-Za-z_\u0080-￿]/.test(char);
const isWordPart = (char: string) => /[A-Za-z0-9_\u0080-￿]/.test(char);

function readQuoted(sql: string, start: number, quote: string, backslashEscapes: boolean) {
  let value = "";
  for (let i = start + 1; i < sql.length; i++) {
    if (backslashEscapes && sql[i] === "\\") {
      value += sql[i + 1] ?? "";
      i++;
    } else if (sql[i] === quote) {
      if (sql[i + 1] !== quote) return { value, end: i + 1 };
      value += quote;
      i++;
    } else {
      value += sql[i];
    }
  }
  throw retry("unreadable_sql", "The statement has a quote that is never closed.");
}

function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const push = (kind: Token["kind"], end: number, value: string) => {
    tokens.push({ kind, text: sql.slice(i, end), value, start: i, end });
    i = end;
  };

  while (i < sql.length) {
    const char = sql[i];
    const next = sql[i + 1] ?? "";

    if (/\s/.test(char)) {
      i++;
    } else if ((char === "-" && next === "-") || (char === "/" && next === "*")) {
      throw deny("sql_comment", "SQL comments are not allowed because they can hide part of a statement.");
    } else if (char === "'") {
      const { value, end } = readQuoted(sql, i, "'", false);
      push("string", end, value);
    } else if ((char === "e" || char === "E") && next === "'") {
      const { value, end } = readQuoted(sql, i + 1, "'", true);
      push("string", end, value);
    } else if ((char === "u" || char === "U") && next === "&") {
      throw deny("unreadable_sql", "Unicode escape syntax is not allowed.");
    } else if (char === '"') {
      const { value, end } = readQuoted(sql, i, '"', false);
      push("quoted", end, value);
    } else if (isWordStart(char)) {
      let end = i + 1;
      while (end < sql.length && isWordPart(sql[end])) end++;
      push("word", end, sql.slice(i, end).toLowerCase());
    } else if (/[0-9]/.test(char)) {
      const match = /^\d+(\.\d+)?([eE][+-]?\d+)?/.exec(sql.slice(i))!;
      push("number", i + match[0].length, match[0]);
    } else if (char === "$" || char === "\\") {
      throw deny("unreadable_sql", `The character "${char}" is not allowed outside quoted text.`);
    } else if (char === ":" && next === ":") {
      push("symbol", i + 2, "::");
    } else {
      push("symbol", i + 1, char);
    }
  }
  return tokens;
}

function checkStatements(tokens: Token[]) {
  const semicolons = tokens.filter((token) => token.value === ";" && token.kind === "symbol");
  const onlyTrailing = semicolons.length === 1 && tokens.at(-1) === semicolons[0];
  if (semicolons.length > 0 && !onlyTrailing) {
    throw deny("multiple_statements", "Only one statement is allowed. Stacked statements are blocked.");
  }
  return onlyTrailing ? tokens.slice(0, -1) : tokens;
}

function checkWords(tokens: Token[]) {
  tokens.forEach((token, index) => {
    if (token.kind !== "word" && token.kind !== "quoted") return;
    const name = token.value.toLowerCase();
    const next = tokens[index + 1]?.value;

    if (token.kind === "word" && COMMANDS.has(name)) {
      throw deny(
        "write_or_admin_command",
        `${name.toUpperCase()} is not allowed. Only SELECT queries can run.`,
      );
    }
    if (token.kind === "word" && name === "for" && ["update", "share", "no", "key"].includes(next ?? "")) {
      throw deny("row_lock", "Row locking clauses are not allowed.");
    }
    if (token.kind === "word" && name === "recursive") {
      throw deny("recursive_query", "Recursive queries are not allowed because they may never finish.");
    }
    if (name.startsWith("pg_") && next !== "(") {
      throw deny("system_catalog", `"${token.value}" is a PostgreSQL system object and cannot be queried.`);
    }
    if (CATALOG_WORDS.has(name) && (token.kind === "word" || name === "information_schema")) {
      throw deny("system_catalog", `"${token.value}" exposes database internals and cannot be queried.`);
    }
  });
}

function checkFunctionCalls(tokens: Token[]) {
  tokens.forEach((token, index) => {
    if ((token.kind !== "word" && token.kind !== "quoted") || tokens[index + 1]?.value !== "(") return;
    const previous = tokens[index - 1]?.value;
    const name = token.value.toLowerCase();
    const isQualified = previous === ".";

    if (name.startsWith("pg_") || FORBIDDEN_FUNCTIONS.has(name)) {
      throw deny("forbidden_function", `The function ${name}() is not allowed.`);
    }
    if (isQualified) {
      throw deny("forbidden_function", "Schema-qualified function calls are not allowed.");
    }
    // "AS name(" names the columns of an alias; "::numeric(" is a type.
    if (previous === "as" || previous === "::") return;
    if (token.kind === "word" && SYNTAX_BEFORE_PAREN.has(name)) return;
    // Quoted names are case-sensitive in PostgreSQL, so they are matched exactly.
    if (!ALLOWED_FUNCTIONS.has(token.kind === "word" ? name : token.value)) {
      throw retry("unsupported_function", `The function ${name}() is not supported. Use standard aggregates.`);
    }
  });
}

/** Returns the statement with an outer LIMIT of at most MAX_ROWS. */
function enforceLimit(sql: string, tokens: Token[]) {
  const last = tokens.at(-1)!;
  const body = sql.slice(0, last.end);
  let depth = 0;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.value === "(" && token.kind === "symbol") depth++;
    else if (token.value === ")" && token.kind === "symbol") depth--;
    else if (depth === 0 && token.kind === "word" && token.value === "fetch") {
      throw retry("unsafe_limit", "Use LIMIT instead of FETCH.");
    } else if (depth === 0 && token.kind === "word" && token.value === "limit") {
      const value = tokens[i + 1];
      const following = tokens[i + 2];
      const isPlain = value && (value.kind === "number" || value.value === "all");
      if (!isPlain || (following && following.value !== "offset")) {
        throw retry("unsafe_limit", "LIMIT must be a plain whole number.");
      }
      if (value.value !== "all" && Number.isInteger(Number(value.value)) && Number(value.value) <= MAX_ROWS) {
        return body;
      }
      return body.slice(0, value.start) + String(MAX_ROWS) + body.slice(value.end);
    }
  }
  return `${body}\nLIMIT ${MAX_ROWS}`;
}

type Node = Record<string, unknown>;

const KNOWN_TABLES = new Set<string>(TABLES);

/**
 * Walks the parsed tree and checks every table reference. `ctes` holds the CTE
 * names visible at this point: a CTE cannot see itself or the ones after it,
 * and its name does not exist outside the query that declares it.
 */
function checkRelations(node: unknown, ctes: ReadonlySet<string>) {
  if (Array.isArray(node)) {
    node.forEach((item) => checkRelations(item, ctes));
    return;
  }
  if (!node || typeof node !== "object") return;
  const record = node as Node;
  let visible = ctes;

  if (Array.isArray(record.with)) {
    const declared = new Set(ctes);
    for (const cte of record.with as Node[]) {
      checkRelations(cte, new Set(declared));
      const name = (cte.name as Node | undefined)?.value ?? cte.name;
      if (typeof name === "string") declared.add(name.toLowerCase());
    }
    visible = declared;
  }
  if (record.into && (record.into as Node).position) {
    throw deny("write_or_admin_command", "SELECT INTO creates a table and is not allowed.");
  }
  if (typeof record.type === "string" && record.type !== "select" && "from" in record && "columns" in record) {
    throw deny("not_a_select", "Only SELECT queries can run.");
  }
  // A column reference also has a `table` key, but it always has a `column` beside it.
  if (typeof record.table === "string" && !("column" in record)) {
    const schema = (record.db ?? record.schema ?? null) as string | null;
    const name = record.table.toLowerCase();
    const allowed = schema
      ? schema === "public" && KNOWN_TABLES.has(name)
      : KNOWN_TABLES.has(name) || visible.has(name);
    if (!allowed) {
      throw retry(
        "unknown_table",
        `Unknown table "${schema ? `${schema}.` : ""}${record.table}". Available tables: ${TABLES.join(", ")}.`,
      );
    }
  }
  for (const [key, value] of Object.entries(record)) {
    if (key !== "with") checkRelations(value, visible);
  }
}

function checkStructure(sql: string) {
  let tree: unknown;
  try {
    tree = new sqlParser.Parser().astify(sql, { database: "Postgresql" });
  } catch (error) {
    const detail = error instanceof Error ? error.message.slice(0, 200) : "unknown parser error";
    throw retry("unreadable_sql", `The statement could not be parsed: ${detail}`);
  }

  const statements = Array.isArray(tree) ? tree : [tree];
  if (statements.length !== 1) throw deny("multiple_statements", "Only one statement is allowed.");
  if ((statements[0] as Node).type !== "select") throw deny("not_a_select", "Only SELECT queries can run.");

  checkRelations(statements[0], new Set());
}

export function validateSql(input: string): GuardrailResult {
  try {
    const sql = input.trim();
    if (!sql) throw retry("unreadable_sql", "The statement is empty.");
    if (sql.length > MAX_SQL_LENGTH) throw deny("unreadable_sql", "The statement is too long.");

    const tokens = checkStatements(tokenize(sql));
    if (tokens.length === 0) throw retry("unreadable_sql", "The statement is empty.");
    checkWords(tokens);
    checkFunctionCalls(tokens);

    const first = tokens.find((token) => token.value !== "(")?.value;
    if (first !== "select" && first !== "with") {
      throw deny("not_a_select", "Only SELECT and WITH ... SELECT queries can run.");
    }

    const limited = enforceLimit(sql, tokens);
    checkStructure(limited);
    return { ok: true, sql: limited };
  } catch (error) {
    if (error instanceof Rejection) {
      return { ok: false, kind: error.kind, rule: error.rule, reason: error.message };
    }
    // Fail closed: an unexpected error never lets a statement through.
    return { ok: false, kind: "repairable", rule: "unreadable_sql", reason: "The statement could not be checked." };
  }
}
