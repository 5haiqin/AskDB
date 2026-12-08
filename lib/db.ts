/**
 * Layer 2 of the SQL defences: every statement runs on a single connection
 * inside a read-only transaction with a timeout, and is always rolled back.
 */
import { Pool, types, type PoolClient } from "@neondatabase/serverless";
import { MAX_ROWS } from "@/lib/guardrails";
import type { Column, ColumnType, Row, Value } from "@/lib/format";

export const STATEMENT_TIMEOUT_MS = 5000;

const NUMERIC_TYPES = new Set([20, 21, 23, 700, 701, 790, 1700]);
const DATE_TYPES = new Set([1082, 1114, 1184]);
const BOOLEAN_TYPE = 16;

const asNumber = (text: string) => Number(text);
const asText = (text: string) => text;
types.setTypeParser(20, asNumber);
types.setTypeParser(1700, asNumber);
// Dates and intervals stay as PostgreSQL wrote them, free of local time zone shifts.
for (const id of [1082, 1114, 1184, 1186]) types.setTypeParser(id, asText);

export function connectionString() {
  const url = process.env.DATABASE_URL_READONLY || process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL_READONLY is not configured");
  return url;
}

export type QueryResult = { columns: Column[]; rows: Row[]; readOnlyVerified: boolean };

/** Runs `work` inside BEGIN TRANSACTION READ ONLY ... ROLLBACK. */
export async function withReadOnly<T>(
  work: (client: PoolClient, readOnlyVerified: boolean) => Promise<T>,
): Promise<T> {
  const pool = new Pool({ connectionString: connectionString(), max: 1, connectionTimeoutMillis: 10_000 });
  pool.on("error", () => {});
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN TRANSACTION READ ONLY");
      await client.query(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT_MS}ms'`);
      const check = await client.query("SHOW transaction_read_only");
      return await work(client, check.rows[0]?.transaction_read_only === "on");
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
    }
  } finally {
    await pool.end().catch(() => {});
  }
}

const columnType = (typeId: number): ColumnType =>
  NUMERIC_TYPES.has(typeId)
    ? "number"
    : DATE_TYPES.has(typeId)
      ? "date"
      : typeId === BOOLEAN_TYPE
        ? "boolean"
        : "text";

const toValue = (value: unknown): Value => {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  return JSON.stringify(value);
};

export function runReadOnly(sql: string): Promise<QueryResult> {
  return withReadOnly(async (client, readOnlyVerified) => {
    // Binding a parameter forces the extended protocol, so PostgreSQL itself refuses
    // more than one statement. The wrapper also caps rows inside the database.
    const result = await client.query({
      text: `SELECT * FROM (\n${sql.replace(/;\s*$/, "")}\n) AS askdb_rows LIMIT $1`,
      values: [MAX_ROWS],
      rowMode: "array",
    });
    const { fields, rows } = result as unknown as {
      fields: { name: string; dataTypeID: number }[];
      rows: unknown[][];
    };

    const seen = new Map<string, number>();
    const columns: Column[] = fields.map((field) => {
      const count = (seen.get(field.name) ?? 0) + 1;
      seen.set(field.name, count);
      return {
        name: count === 1 ? field.name : `${field.name}_${count}`,
        type: columnType(field.dataTypeID),
      };
    });

    return {
      columns,
      rows: rows.map((row) => Object.fromEntries(columns.map((column, i) => [column.name, toValue(row[i])]))),
      readOnlyVerified,
    };
  });
}
