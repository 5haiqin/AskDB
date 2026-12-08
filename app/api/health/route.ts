import { withReadOnly } from "@/lib/db";
import type { HealthResponse } from "@/lib/format";
import { MODEL } from "@/lib/llm";
import { getSchema } from "@/lib/schema";

export const dynamic = "force-dynamic";

export async function GET() {
  const llm = { configured: Boolean(process.env.GEMINI_API_KEY), model: MODEL };
  let health: HealthResponse;

  try {
    const { latencyMs, readOnlyRole } = await withReadOnly(async (client) => {
      const startedAt = Date.now();
      const result = await client.query("SELECT current_user AS role");
      return { latencyMs: Date.now() - startedAt, readOnlyRole: result.rows[0].role === "askdb_reader" };
    });
    const { tables } = await getSchema();
    const totalRows = tables.reduce((sum, table) => sum + table.rowCount, 0);
    const ready = totalRows > 0 && llm.configured;
    health = {
      status: ready ? "ok" : "degraded",
      ready,
      database: { connected: true, latencyMs, readOnlyRole },
      llm,
      totalRows,
      tables,
    };
  } catch (error) {
    console.error("Health check failed", error instanceof Error ? error.message : error);
    health = {
      status: "degraded",
      ready: false,
      database: { connected: false, latencyMs: null, readOnlyRole: false },
      llm,
      totalRows: 0,
      tables: [],
    };
  }

  return Response.json(health, {
    status: health.database.connected ? 200 : 503,
    headers: { "cache-control": "no-store" },
  });
}
