import { beforeEach, describe, expect, it, vi } from "vitest";
import { answerQuestion, looksLikeSql, type AgentDeps } from "@/lib/agent";
import { STARTERS } from "@/lib/demoCache";
import { LlmError, type Plan } from "@/lib/llm";

const plan = (sql: string, over: Partial<Plan> = {}): Plan => ({
  sql,
  explanation: "Counts orders.",
  chartType: "table",
  xKey: "orders",
  yKey: "orders",
  title: "Orders",
  insight: "Counts every status.",
  ...over,
});

const result = { columns: [{ name: "orders", type: "number" as const }], rows: [{ orders: 7 }], readOnlyVerified: true };
const pgError = (code: string, message: string) => Object.assign(new Error(message), { code });

let deps: AgentDeps;
const generate = vi.fn<AgentDeps["generate"]>();
const run = vi.fn<AgentDeps["run"]>();

beforeEach(() => {
  generate.mockReset().mockResolvedValue(plan("SELECT COUNT(*) AS orders FROM orders"));
  run.mockReset().mockResolvedValue(result);
  deps = {
    generate,
    run,
    schema: async () => "schema",
    allowModel: () => true,
    model: "test-model",
    cache: new Map(),
  };
});

describe("answerQuestion", () => {
  it("answers a question and reports stages and metadata", async () => {
    const stages: string[] = [];
    const response = await answerQuestion("How many orders?", deps, (stage) => stages.push(stage));
    expect(stages).toEqual(["schema", "sql", "guardrails", "query"]);
    expect(response).toMatchObject({
      status: "ok",
      sql: "SELECT COUNT(*) AS orders FROM orders\nLIMIT 100",
      meta: { retries: 0, rowCount: 1, cached: false, modelUsed: "test-model", readOnlyVerified: true, source: "live" },
    });
  });

  it("feeds the PostgreSQL error back to the model and retries", async () => {
    run.mockRejectedValueOnce(pgError("42703", 'column "total" does not exist'));
    const response = await answerQuestion("How many orders?", deps);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[1][0].previous?.error).toContain('column "total" does not exist');
    expect(response).toMatchObject({ status: "ok", meta: { retries: 1 } });
  });

  it("gives up after two retries", async () => {
    run.mockRejectedValue(pgError("42601", "syntax error"));
    const response = await answerQuestion("How many orders?", deps);
    expect(generate).toHaveBeenCalledTimes(3);
    expect(response).toMatchObject({ status: "error", meta: { retries: 2 } });
  });

  it("repairs a table the model invented", async () => {
    generate.mockResolvedValueOnce(plan("SELECT * FROM invoices"));
    const response = await answerQuestion("Show invoices", deps);
    expect(response).toMatchObject({ status: "ok", meta: { retries: 1 } });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("never retries or runs a security violation", async () => {
    generate.mockResolvedValue(plan("DELETE FROM customers"));
    const response = await answerQuestion("Delete all customers", deps);
    expect(response).toMatchObject({
      status: "blocked",
      blocked: true,
      ruleTriggered: "write_or_admin_command",
      attemptedQuery: "DELETE FROM customers",
    });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it("blocks typed SQL without calling the model", async () => {
    const response = await answerQuestion("DROP TABLE orders", deps);
    expect(response).toMatchObject({ status: "blocked", blocked: true });
    expect(generate).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("treats a database permission error as a block", async () => {
    run.mockRejectedValue(pgError("42501", "permission denied"));
    const response = await answerQuestion("How many orders?", deps);
    expect(response).toMatchObject({ status: "blocked", ruleTriggered: "database_permission" });
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("runs starters live without the model", async () => {
    const response = await answerQuestion(STARTERS[0].question, deps);
    expect(generate).not.toHaveBeenCalled();
    expect(response).toMatchObject({ status: "ok", meta: { cached: true, source: "live", modelUsed: null } });
  });

  it("serves a labelled snapshot when the database is unreachable", async () => {
    run.mockRejectedValue(new Error("connect ETIMEDOUT"));
    const response = await answerQuestion(STARTERS[0].label, deps);
    expect(response).toMatchObject({ status: "ok", meta: { source: "snapshot", readOnlyVerified: false } });
  });

  it("explains rate limits and hides connection errors", async () => {
    generate.mockRejectedValueOnce(new LlmError("rate_limited", "429"));
    expect(await answerQuestion("How many orders?", deps)).toMatchObject({ status: "rate_limited" });

    run.mockRejectedValue(new Error("password authentication failed for user secret_user"));
    const response = await answerQuestion("How many customers?", deps);
    expect(response.status).toBe("error");
    expect(JSON.stringify(response)).not.toContain("secret_user");
  });

  it("reuses generated SQL for a repeated question", async () => {
    await answerQuestion("How many orders?", deps);
    const second = await answerQuestion("how many orders", deps);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(second).toMatchObject({ status: "ok", meta: { cached: true } });
  });

  it("does not present a query that reads no table as an answer", async () => {
    generate.mockResolvedValue(plan("SELECT 1;"));
    expect(await answerQuestion("Show me the passwords", deps)).toMatchObject({ status: "unanswerable" });
    expect(run).not.toHaveBeenCalled();
  });

  it("passes on an unanswerable question and drops invented figures", async () => {
    generate.mockResolvedValueOnce(plan("", { explanation: "No weather data." }));
    expect(await answerQuestion("Weather?", deps)).toMatchObject({ status: "unanswerable", message: "No weather data." });

    generate.mockResolvedValueOnce(plan("SELECT COUNT(*) AS orders FROM orders", { insight: "Sales rose 40%." }));
    const response = await answerQuestion("Anything", deps);
    expect(response.status === "ok" && response.spec.note).toBe("");
  });
});

describe("looksLikeSql", () => {
  it.each(["DROP TABLE orders", "delete from customers", "SELECT * FROM orders", "SELECT pg_sleep(5)",
    "revenue; DROP TABLE orders", "truncate orders", "update products set unit_price = 0"])("is SQL: %s", (text) => {
    expect(looksLikeSql(text)).toBe(true);
  });

  it.each(["Create a chart of revenue", "Update me on sales", "Select the best products from last month",
    "Which orders dropped?", "With which segment do we earn most?", "Delete all customers"])("is English: %s", (text) => {
    expect(looksLikeSql(text)).toBe(false);
  });
});
