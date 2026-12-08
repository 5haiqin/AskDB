/** Reads the live schema from PostgreSQL and caches it in memory. */
import { withReadOnly } from "@/lib/db";
import { TABLES, type TableInfo } from "@/lib/format";

const TTL_MS = 10 * 60 * 1000;

/** Low-cardinality text columns whose exact values the model needs to know. */
const ENUMERATED: [table: string, column: string][] = [
  ["customers", "segment"],
  ["orders", "status"],
  ["products", "category"],
  ["regions", "name"],
];

export type Schema = { tables: TableInfo[]; values: Record<string, string[]> };

let cached: { at: number; schema: Schema } | null = null;

async function introspect(): Promise<Schema> {
  return withReadOnly(async (client) => {
    const names = [...TABLES];
    const columns = await client.query(
      `SELECT table_name, column_name, data_type
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ANY($1)
        ORDER BY table_name, ordinal_position`,
      [names],
    );
    // Keys come from pg_catalog: information_schema hides constraints from read-only roles.
    const keys = await client.query(
      `SELECT rel.relname AS table_name, att.attname AS column_name, con.contype AS kind,
              target.relname AS ref_table, ref.attname AS ref_column
         FROM pg_constraint con
         JOIN pg_class rel ON rel.oid = con.conrelid
         JOIN pg_namespace ns ON ns.oid = rel.relnamespace
         JOIN pg_attribute att ON att.attrelid = rel.oid AND att.attnum = ANY (con.conkey)
         LEFT JOIN pg_class target ON target.oid = con.confrelid
         LEFT JOIN pg_attribute ref ON ref.attrelid = con.confrelid AND ref.attnum = con.confkey[1]
        WHERE ns.nspname = 'public' AND con.contype IN ('p', 'f') AND rel.relname = ANY($1)`,
      [names],
    );
    const counts = await client.query(
      names.map((name) => `SELECT '${name}' AS name, COUNT(*)::int AS count FROM ${name}`).join(" UNION ALL "),
    );

    const values: Record<string, string[]> = {};
    for (const [table, column] of ENUMERATED) {
      const result = await client.query(`SELECT DISTINCT ${column} AS value FROM ${table} ORDER BY 1 LIMIT 20`);
      values[`${table}.${column}`] = result.rows.map((row) => String(row.value));
    }

    const tables: TableInfo[] = names.map((name) => ({
      name,
      rowCount: Number(counts.rows.find((row) => row.name === name)?.count ?? 0),
      columns: columns.rows
        .filter((row) => row.table_name === name)
        .map((row) => {
          const own = keys.rows.filter((key) => key.table_name === name && key.column_name === row.column_name);
          const foreign = own.find((key) => key.kind === "f");
          return {
            name: String(row.column_name),
            type: String(row.data_type),
            primaryKey: own.some((key) => key.kind === "p"),
            references: foreign ? `${foreign.ref_table}.${foreign.ref_column}` : null,
          };
        }),
    }));
    return { tables, values };
  });
}

export async function getSchema(): Promise<Schema> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.schema;
  const schema = await introspect();
  cached = { at: Date.now(), schema };
  return schema;
}

export function describeSchema({ tables, values }: Schema) {
  const body = tables
    .map((table) => {
      const columns = table.columns
        .map((column) => {
          const key = column.primaryKey ? " primary key" : column.references ? ` references ${column.references}` : "";
          const allowed = values[`${table.name}.${column.name}`];
          const list = allowed ? ` values: ${allowed.map((value) => `'${value}'`).join(", ")}` : "";
          return `  ${column.name} ${column.type}${key}${list}`;
        })
        .join("\n");
      return `${table.name} (${table.rowCount} rows)\n${columns}`;
    })
    .join("\n\n");
  return body;
}
