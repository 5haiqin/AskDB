import { z } from "zod";
import { answerQuestion, defaultDeps } from "@/lib/agent";
import type { Meta, QueryResponse } from "@/lib/format";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

const WINDOW_MS = 60_000;
const REQUESTS_PER_WINDOW = 40;
const MODEL_CALLS_PER_WINDOW = 10;

const bodySchema = z.object({ question: z.string().trim().min(1).max(500) });

/** Best-effort limiter: each serverless instance keeps its own counts. */
const hits = new Map<string, number[]>();
function allow(key: string, limit: number) {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((time) => now - time < WINDOW_MS);
  if (hits.size > 5000) hits.clear();
  if (recent.length >= limit) {
    hits.set(key, recent);
    return false;
  }
  hits.set(key, [...recent, now]);
  return true;
}

const emptyMeta: Meta = {
  latencyMs: 0,
  retries: 0,
  rowCount: 0,
  cached: false,
  modelUsed: null,
  readOnlyVerified: false,
  source: "none",
};
const refusal = (status: "rate_limited" | "error", message: string): QueryResponse => ({
  status,
  message,
  meta: emptyMeta,
});
const FAILED = refusal("error", "Something went wrong while answering. Please try again.");

export async function POST(request: Request) {
  const body = bodySchema.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return Response.json(refusal("error", "Send a question of 1 to 500 characters."), { status: 400 });
  }

  // Vercel sets x-real-ip itself, so a visitor cannot spoof it.
  const ip = request.headers.get("x-real-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0] ?? "local";
  if (!allow(`all:${ip}`, REQUESTS_PER_WINDOW)) {
    return Response.json(refusal("rate_limited", "Too many requests. Wait a minute and try again."), { status: 429 });
  }
  const deps = defaultDeps(() => allow(`model:${ip}`, MODEL_CALLS_PER_WINDOW));
  const { question } = body.data;

  if (!request.headers.get("accept")?.includes("application/x-ndjson")) {
    try {
      return Response.json(await answerQuestion(question, deps));
    } catch (error) {
      console.error("Query failed", error);
      return Response.json(FAILED, { status: 500 });
    }
  }

  // Stream each pipeline stage as it starts, then the result, one JSON object per line.
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (value: unknown) => controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
      try {
        const data = await answerQuestion(question, deps, (stage) => send({ type: "stage", stage }));
        send({ type: "result", data });
      } catch (error) {
        console.error("Query failed", error);
        send({ type: "result", data: FAILED });
      }
      controller.close();
    },
  });
  return new Response(stream, {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" },
  });
}
