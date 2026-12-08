import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generatePlan } from "@/lib/llm";

const plan = { sql: "SELECT 1", explanation: "e", chartType: "table", xKey: "a", yKey: "a", title: "t", insight: "i" };
const reply = (status: number) =>
  new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(plan) }] } }] }), { status });
const request = { question: "q", schema: "s" };
const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubEnv("GEMINI_API_KEY", "test-key");
  vi.stubGlobal("fetch", fetchMock);
  vi.useFakeTimers();
});
afterEach(() => {
  fetchMock.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const settle = async <T>(promise: Promise<T>) => {
  const outcome = promise.then(
    (value) => ({ value, error: undefined }),
    (error) => ({ value: undefined, error }),
  );
  await vi.runAllTimersAsync();
  return outcome;
};

describe("generatePlan", () => {
  it("recovers from an overloaded model", async () => {
    fetchMock.mockResolvedValueOnce(reply(503)).mockResolvedValueOnce(reply(503)).mockResolvedValueOnce(reply(200));
    expect((await settle(generatePlan(request))).value).toEqual(plan);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("gives up after three attempts", async () => {
    fetchMock.mockImplementation(async () => reply(503));
    expect((await settle(generatePlan(request))).error).toMatchObject({ kind: "unavailable" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not hammer a rate limit", async () => {
    fetchMock.mockResolvedValue(reply(429));
    expect((await settle(generatePlan(request))).error).toMatchObject({ kind: "rate_limited" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects output that does not match the schema", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ candidates: [] })));
    expect((await settle(generatePlan(request))).error).toMatchObject({ kind: "bad_output" });
  });
});
