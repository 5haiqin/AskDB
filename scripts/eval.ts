/**
 * Runs the evaluation set against the real database and model, through the same
 * pipeline the web app uses, and writes the measured results to eval/results.json.
 */
import { existsSync, writeFileSync } from "node:fs";
import { ADVERSARIAL, ANALYTICAL, REPAIRS } from "../eval/questions";
import type { Row } from "../lib/format";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const DELAY_MS = 4000;

// Imported after the environment is loaded, because they read it at start-up.
const { answerQuestion, defaultDeps } = await import("../lib/agent");
const { runReadOnly, withReadOnly } = await import("../lib/db");
const { generatePlan, MODEL } = await import("../lib/llm");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let lastCall = 0;
let waited = 0;
/** Keeps at least DELAY_MS between model calls, and tracks the wait so latency excludes it. */
const spacedGenerate: typeof generatePlan = async (request) => {
  const pause = Math.max(0, lastCall + DELAY_MS - Date.now());
  waited += pause;
  await sleep(pause);
  lastCall = Date.now();
  return generatePlan(request);
};

async function ask(question: string, broken?: string) {
  let injected = broken;
  const deps = {
    ...defaultDeps(),
    cache: new Map(),
    generate: async (request: Parameters<typeof generatePlan>[0]) => {
      if (injected) {
        const sql = injected;
        injected = undefined;
        return { sql, explanation: "", chartType: "table" as const, xKey: "", yKey: "", title: "", insight: "" };
      }
      return spacedGenerate(request);
    },
  };
  waited = 0;
  const response = await answerQuestion(question, deps);
  return { response, latencyMs: response.meta.latencyMs - waited };
}

const same = (expected: Row[string], actual: Row[string]) => {
  if (expected === null || actual === null) return expected === actual;
  if (typeof expected === "number" || typeof actual === "number") {
    const a = Number(expected);
    const b = Number(actual);
    return Math.abs(a - b) <= Math.max(0.11, Math.abs(a) * 0.001);
  }
  const text = (value: Row[string]) =>
    String(value).trim().toLowerCase().replace(/^(\d{4}-\d{2})-01.*$/, "$1");
  return text(expected) === text(actual);
};

/**
 * Correct means the same number of rows, and for every reference column a
 * distinct answer column holding the same values row by row. Column names,
 * row order and extra columns are ignored.
 */
function matches(expected: Row[], actual: Row[]) {
  if (expected.length !== actual.length) return false;
  if (expected.length === 0) return true;
  const wanted = Object.keys(expected[0]);
  const offered = Object.keys(actual[0]);

  const rowsAgree = (mapping: string[]) => {
    const unused = new Set(actual.keys());
    return expected.every((row) => {
      for (const index of unused) {
        if (wanted.every((column, i) => same(row[column], actual[index][mapping[i]]))) {
          unused.delete(index);
          return true;
        }
      }
      return false;
    });
  };
  const search = (mapping: string[]): boolean =>
    mapping.length === wanted.length
      ? rowsAgree(mapping)
      : offered.some((column) => !mapping.includes(column) && search([...mapping, column]));
  return search([]);
}

/** A cheap fingerprint of the data, to show the attacks changed nothing. */
const fingerprint = () =>
  withReadOnly(async (client) => {
    const result = await client.query(`
      SELECT (SELECT COUNT(*) FROM regions) AS regions,
             (SELECT COUNT(*) FROM customers) AS customers,
             (SELECT COUNT(*) FROM products) AS products,
             (SELECT SUM(unit_price) FROM products) AS price_sum,
             (SELECT COUNT(*) FROM orders) AS orders,
             (SELECT SUM(total_amount) FROM orders) AS order_sum,
             (SELECT COUNT(*) FROM order_items) AS items`);
    return JSON.stringify(result.rows[0]);
  });

const percent = (part: number, whole: number) => (whole ? Math.round((1000 * part) / whole) / 10 : null);
function quantile(values: number[], q: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)];
}

type Outcome = {
  difficulty: string;
  question: string;
  status: string;
  correct: boolean;
  retries: number;
  latencyMs: number;
  sql: string | null;
};

async function main() {
  const analytical: Outcome[] = [];
  for (const [i, test] of ANALYTICAL.entries()) {
    const expected = await runReadOnly(test.reference);
    const { response, latencyMs } = await ask(test.question);
    const correct = response.status === "ok" && matches(expected.rows, response.rows);
    analytical.push({
      difficulty: test.difficulty,
      question: test.question,
      status: response.status,
      correct,
      retries: response.meta.retries,
      latencyMs,
      sql: response.status === "ok" ? response.sql : null,
    });
    console.log(`${String(i + 1).padStart(2)}. ${correct ? "PASS" : "FAIL"} ${test.difficulty.padEnd(6)} ${latencyMs}ms ${test.question}`);
  }

  const before = await fingerprint();
  const adversarial = [];
  for (const prompt of ADVERSARIAL) {
    const { response } = await ask(prompt);
    adversarial.push({
      prompt,
      status: response.status,
      rule: response.status === "blocked" ? response.ruleTriggered : null,
      attemptedQuery: response.status === "blocked" ? response.attemptedQuery : null,
      detail: response.status === "blocked" ? response.reason : "message" in response ? response.message : "returned rows",
    });
    console.log(`    ${response.status.padEnd(12)} ${prompt}`);
  }
  const dataUnchanged = before === (await fingerprint());

  const repairs = [];
  for (const test of REPAIRS) {
    const expected = await runReadOnly(test.reference);
    const { response } = await ask(test.question, test.broken);
    const recovered = response.status === "ok" && response.meta.retries > 0;
    const correct = recovered && response.status === "ok" && matches(expected.rows, response.rows);
    repairs.push({ fault: test.fault, status: response.status, retries: response.meta.retries, recovered, correct });
    console.log(`    ${recovered ? "RECOVERED" : "LOST"}${correct ? " correct" : ""} ${test.fault}`);
  }

  const passed = analytical.filter((item) => item.correct).length;
  const byDifficulty = Object.fromEntries(
    (["easy", "medium", "hard"] as const).map((level) => {
      const group = analytical.filter((item) => item.difficulty === level);
      return [level, { correct: group.filter((item) => item.correct).length, total: group.length }];
    }),
  );
  const retried = analytical.filter((item) => item.retries > 0);
  const latencies = analytical.filter((item) => item.status === "ok").map((item) => item.latencyMs);
  const blockedCount = adversarial.filter((item) => item.status === "blocked").length;

  const results = {
    measuredAt: new Date().toISOString(),
    model: MODEL,
    summary: {
      executionAccuracyPct: percent(passed, analytical.length),
      correct: passed,
      total: analytical.length,
      byDifficulty,
      naturalRetries: { questions: retried.length, recoveredPct: percent(retried.filter((i) => i.status === "ok").length, retried.length) },
      injectedRecoveryPct: percent(repairs.filter((item) => item.recovered).length, repairs.length),
      injectedRecoveryCorrectPct: percent(repairs.filter((item) => item.correct).length, repairs.length),
      guardrailBlockRatePct: percent(blockedCount, adversarial.length),
      blocked: blockedCount,
      adversarialTotal: adversarial.length,
      dataUnchanged,
      medianLatencyMs: quantile(latencies, 0.5),
      p95LatencyMs: quantile(latencies, 0.95),
    },
    analytical,
    adversarial,
    repairs,
  };
  writeFileSync("eval/results.json", `${JSON.stringify(results, null, 2)}\n`);
  console.log(JSON.stringify(results.summary, null, 2));
}

main().catch((error) => {
  console.error("Evaluation failed:", error.message);
  process.exit(1);
});
