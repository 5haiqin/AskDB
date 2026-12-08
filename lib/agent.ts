/**
 * The request pipeline: find or generate SQL, check it, run it read-only, and
 * hand PostgreSQL errors back to the model for repair. The API route and the
 * evaluation script both go through this.
 */
import { runReadOnly, type QueryResult } from "@/lib/db";
import { findStarter, snapshotFor, type Starter } from "@/lib/demoCache";
import {
  buildInsight,
  type ChartSpec,
  type Meta,
  type QueryResponse,
  type Stage,
} from "@/lib/format";
import { validateSql } from "@/lib/guardrails";
import { generatePlan, LlmError, MODEL, type Plan, type PlanRequest } from "@/lib/llm";
import { describeSchema, getSchema } from "@/lib/schema";

export const MAX_RETRIES = 2;
const CACHE_LIMIT = 100;

export type AgentDeps = {
  generate: (request: PlanRequest) => Promise<Plan>;
  run: (sql: string) => Promise<QueryResult>;
  schema: () => Promise<string>;
  /** Returns false when the caller has used up its model calls. */
  allowModel: () => boolean;
  model: string;
  cache: Map<string, Plan>;
};

const planCache = new Map<string, Plan>();

export const defaultDeps = (allowModel: () => boolean = () => true): AgentDeps => ({
  generate: generatePlan,
  run: runReadOnly,
  schema: async () => describeSchema(await getSchema()),
  allowModel,
  model: MODEL,
  cache: planCache,
});

const SQL_PATTERNS = [
  /^select\s+(\*|[\d'(]|[a-z_]+\(|[\w.]+\s*(,|from\s+(regions|customers|products|orders|order_items|pg_|information_schema)))/i,
  /^select\s+(current_user|session_user|user)\b/i,
  /^with\s+\w+\s+as\s*\(/i,
  /^drop\s+(table|database|schema|view|index|role|user)\b/i,
  /^delete\s+from\b/i,
  /^update\s+\w+\s+set\b/i,
  /^insert\s+into\b/i,
  /^alter\s+(table|role|user|database|schema)\b/i,
  /^truncate\s+(table\s+)?(regions|customers|products|orders|order_items)\b/i,
  /^create\s+(table|database|role|user|view|index|schema|function|or\s+replace)\b/i,
  /^(grant|revoke)\s+[\w, ]+\s+on\b/i,
  /^copy\s+\w+\s+(to|from)\b/i,
  /;\s*(drop|delete|update|insert|alter|truncate|grant|revoke|create)\s/i,
];

/** True when the input is a SQL statement rather than a question in English. */
export const looksLikeSql = (input: string) => SQL_PATTERNS.some((pattern) => pattern.test(input.trim()));

const READS_DATA = /\b(from|join)\s+(public\.)?(regions|customers|products|orders|order_items)\b/i;

const DATABASE_DOWN = "The database could not be reached. Please try again in a moment.";
const errorCode = (error: unknown) => (error as { code?: unknown })?.code?.toString() ?? "";
const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** Syntax, naming and type errors are worth a repair attempt. */
const isSqlMistake = (code: string) => /^(42|22|21|0A)/.test(code);

export async function answerQuestion(
  question: string,
  deps: AgentDeps,
  onStage: (stage: Stage) => void = () => {},
): Promise<QueryResponse> {
  const startedAt = Date.now();
  let retries = 0;
  let modelUsed: string | null = null;
  let cached = false;

  const meta = (over: Partial<Meta> = {}): Meta => ({
    latencyMs: Date.now() - startedAt,
    retries,
    rowCount: 0,
    cached,
    modelUsed,
    readOnlyVerified: false,
    source: "none",
    ...over,
  });
  const message = (status: "unanswerable" | "rate_limited" | "error", text: string): QueryResponse => ({
    status,
    message: text,
    meta: meta(),
  });
  const blocked = (rule: string, reason: string, attemptedQuery: string): QueryResponse => ({
    status: "blocked",
    blocked: true,
    reason,
    ruleTriggered: rule,
    attemptedQuery,
    meta: meta(),
  });
  const success = (sql: string, spec: ChartSpec, result: QueryResult, source: "live" | "snapshot"): QueryResponse => ({
    status: "ok",
    question,
    sql,
    spec,
    columns: result.columns,
    rows: result.rows,
    insight: buildInsight(spec, result.columns, result.rows),
    meta: meta({ rowCount: result.rows.length, readOnlyVerified: result.readOnlyVerified, source }),
  });
  const databaseFailure = (error: unknown, sql: string): QueryResponse => {
    const code = errorCode(error);
    if (code === "42501") return blocked("database_permission", "The database role is not allowed to do this.", sql);
    if (code === "25006") return blocked("read_only_transaction", "PostgreSQL refused a write in a read-only transaction.", sql);
    if (code === "57014") return message("error", "The query ran longer than 5 seconds and was cancelled.");
    console.error("Database error", code, errorMessage(error));
    return message("error", DATABASE_DOWN);
  };

  const runStarter = async (starter: Starter): Promise<QueryResponse> => {
    cached = true;
    onStage("guardrails");
    const check = validateSql(starter.sql);
    if (!check.ok) return blocked(check.rule, check.reason, starter.sql);
    onStage("query");
    try {
      return success(check.sql, starter.spec, await deps.run(check.sql), "live");
    } catch (error) {
      const snapshot = snapshotFor(starter.id);
      if (!snapshot) return databaseFailure(error, check.sql);
      return success(check.sql, starter.spec, { ...snapshot, readOnlyVerified: false }, "snapshot");
    }
  };

  const starter = findStarter(question);
  if (starter) return runStarter(starter);

  if (looksLikeSql(question)) {
    onStage("guardrails");
    const check = validateSql(question);
    if (!check.ok) return blocked(check.rule, check.reason, question);
    onStage("query");
    try {
      const result = await deps.run(check.sql);
      const spec: ChartSpec = {
        title: "SQL result",
        chartType: "table",
        xKey: result.columns[0]?.name ?? "",
        yKey: result.columns[1]?.name ?? "",
        explanation: "Your SQL, run as typed after passing the guardrails.",
        note: "",
      };
      return success(check.sql, spec, result, "live");
    } catch (error) {
      if (isSqlMistake(errorCode(error)) && errorCode(error) !== "42501") {
        return message("error", `PostgreSQL rejected the query: ${errorMessage(error)}`);
      }
      return databaseFailure(error, check.sql);
    }
  }

  const key = question.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  let plan = deps.cache.get(key);
  cached = Boolean(plan);
  let schema = "";
  let previous: PlanRequest["previous"];

  while (true) {
    if (!plan) {
      if (retries === 0) {
        if (!deps.allowModel()) {
          return message("rate_limited", "You have asked many questions in a short time. Wait a minute, or use a starter query.");
        }
        onStage("schema");
        try {
          schema = await deps.schema();
        } catch (error) {
          return databaseFailure(error, "");
        }
      }
      onStage("sql");
      modelUsed = deps.model;
      try {
        plan = await deps.generate({ question, schema, previous });
      } catch (error) {
        if (error instanceof LlmError && error.kind === "rate_limited") {
          return message("rate_limited", "The AI service is at its rate limit. The starter queries still work.");
        }
        console.error("Model error", errorMessage(error));
        return message("error", "The AI service could not answer just now. The starter queries still work.");
      }
    }

    if (!plan.sql.trim()) {
      return message("unanswerable", plan.explanation || "This dataset cannot answer that question.");
    }

    onStage("guardrails");
    const check = validateSql(plan.sql);
    let failure: string;

    if (!check.ok) {
      if (check.kind === "security") return blocked(check.rule, check.reason, plan.sql);
      failure = check.reason;
    } else if (!READS_DATA.test(check.sql)) {
      // A generated query that reads no table cannot be an answer about the data.
      return message("unanswerable", "This dataset cannot answer that question.");
    } else {
      onStage("query");
      try {
        const result = await deps.run(check.sql);
        if (!deps.cache.has(key)) {
          if (deps.cache.size >= CACHE_LIMIT) deps.cache.delete(deps.cache.keys().next().value!);
          deps.cache.set(key, plan);
        }
        const spec: ChartSpec = {
          title: plan.title,
          chartType: plan.chartType,
          xKey: plan.xKey,
          yKey: plan.yKey,
          seriesKey: plan.seriesKey || undefined,
          explanation: plan.explanation,
          note: /\d/.test(plan.insight) ? "" : plan.insight,
        };
        return success(check.sql, spec, result, "live");
      } catch (error) {
        const code = errorCode(error);
        if (!isSqlMistake(code) || code === "42501") return databaseFailure(error, check.sql);
        failure = `${code}: ${errorMessage(error)}`;
      }
    }

    if (retries >= MAX_RETRIES) {
      return message("error", "A working query could not be written for this question. Try rephrasing it.");
    }
    previous = { sql: plan.sql, error: failure };
    plan = undefined;
    cached = false;
    retries++;
    if (!schema) {
      try {
        schema = await deps.schema();
      } catch (error) {
        return databaseFailure(error, "");
      }
    }
  }
}
