"use client";

import { ArrowDown, ArrowUp, Check, ChevronRight, Copy, Download, Loader2, RotateCcw, Search, ShieldAlert, ShieldCheck } from "lucide-react";
import dynamic from "next/dynamic";
import { useMemo, useState } from "react";
import { STARTERS } from "@/lib/demoCache";
import {
  columnLabel,
  formatValue,
  resolveChart,
  toCsv,
  type BlockedResponse,
  type Column,
  type MessageResponse,
  type OkResponse,
  type QueryResponse,
  type Row,
  type Stage,
} from "@/lib/format";

const ResultChart = dynamic(() => import("@/components/ResultChart"), {
  ssr: false,
  loading: () => <div className="h-[320px] animate-pulse rounded-md bg-panel" />,
});

const STAGES: { id: Stage; label: string }[] = [
  { id: "schema", label: "Reading schema" },
  { id: "sql", label: "Synthesizing SQL" },
  { id: "guardrails", label: "Verifying guardrails" },
  { id: "query", label: "Querying Neon" },
];

export function Stages({ current }: { current: Stage | null }) {
  const position = STAGES.findIndex((stage) => stage.id === current);
  return (
    <div className="flex flex-col gap-4">
      <ol className="card flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:gap-5">
        {STAGES.map((stage, index) => {
          const state = index === position ? "active" : index < position ? "done" : "waiting";
          return (
            <li
              key={stage.id}
              aria-current={state === "active" ? "step" : undefined}
              className={`flex items-center gap-2 text-[13px] transition-colors ${state === "waiting" ? "text-muted" : "text-ink"} ${state === "active" ? "font-medium" : ""}`}
            >
              {state === "active" ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
              ) : state === "done" ? (
                <Check className="size-3.5" aria-hidden />
              ) : (
                <span className="mx-1 size-1.5 rounded-full bg-line" aria-hidden />
              )}
              {stage.label}
            </li>
          );
        })}
      </ol>
      <div className="h-24 animate-pulse rounded-lg bg-panel" aria-hidden />
      <div className="h-[340px] animate-pulse rounded-lg bg-panel" aria-hidden />
    </div>
  );
}

function InsightStrip({ response }: { response: OkResponse }) {
  const { insight, spec, meta } = response;
  return (
    <section className="card flex flex-col gap-4 p-5 md:flex-row md:items-start md:justify-between">
      <div className="min-w-0">
        <h2 className="text-xs font-semibold tracking-wider text-muted uppercase">{spec.title}</h2>
        <p className="mt-1 text-xl font-semibold tracking-tight text-balance">{insight.headline}</p>
        {spec.note && <p className="mt-1 text-[13px] text-muted">{spec.note}</p>}
        {meta.source === "snapshot" && (
          <p className="mt-2 inline-block rounded border px-2 py-0.5 text-xs font-medium">
            Snapshot: the database is unreachable, so these are saved rows.
          </p>
        )}
      </div>
      {insight.metrics.length > 0 && (
        <dl className="flex shrink-0 flex-wrap gap-x-6 gap-y-3 md:justify-end">
          {insight.metrics.map((metric) => (
            <div key={metric.label}>
              <dt className="text-xs text-muted">{metric.label}</dt>
              <dd className="font-mono text-lg font-semibold">{metric.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

function download(filename: string, content: string) {
  const url = URL.createObjectURL(new Blob(["﻿", content], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function compare(a: Row[string], b: Row[string]) {
  if (a === null) return 1;
  if (b === null) return -1;
  return typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b));
}

function DataTable({ columns, rows, title }: { columns: Column[]; rows: Row[]; title: string }) {
  const [sort, setSort] = useState<{ name: string; ascending: boolean } | null>(null);
  const [filter, setFilter] = useState("");

  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const matched = needle
      ? rows.filter((row) =>
          columns.some((column) => formatValue(row[column.name], column).toLowerCase().includes(needle)),
        )
      : rows;
    if (!sort) return matched;
    const direction = sort.ascending ? 1 : -1;
    return [...matched].sort((a, b) => direction * compare(a[sort.name], b[sort.name]));
  }, [rows, columns, filter, sort]);

  const filename = `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "askdb"}.csv`;

  return (
    <section className="card min-w-0 overflow-hidden" aria-label="Data table">
      <div className="flex flex-wrap items-center gap-2 border-b p-2">
        <label className="flex h-8 min-w-40 flex-1 items-center gap-2 rounded-md border px-2.5 focus-within:border-ink/40">
          <Search className="size-3.5 text-muted" aria-hidden />
          <span className="sr-only">Filter rows</span>
          <input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Filter rows"
            className="w-full bg-transparent text-[13px] outline-none placeholder:text-muted"
          />
        </label>
        <span className="font-mono text-xs text-muted">
          {visible.length} of {rows.length}
        </span>
        <button type="button" className="button" onClick={() => download(filename, toCsv(columns, visible))}>
          <Download className="size-3.5" aria-hidden />
          Export CSV
        </button>
      </div>
      <div className="max-h-[420px] overflow-auto">
        <table className="w-full border-collapse text-[13px]">
          <thead className="sticky top-0 bg-panel">
            <tr>
              {columns.map((column) => {
                const sorted = sort?.name === column.name ? sort : null;
                const numeric = column.type === "number";
                return (
                  <th
                    key={column.name}
                    scope="col"
                    aria-sort={sorted ? (sorted.ascending ? "ascending" : "descending") : "none"}
                    className="border-b p-0 whitespace-nowrap"
                  >
                    <button
                      type="button"
                      onClick={() => setSort({ name: column.name, ascending: sorted ? !sorted.ascending : !numeric })}
                      className={`flex w-full items-center gap-1 px-3 py-2 text-xs font-semibold text-muted hover:text-ink ${numeric ? "justify-end" : ""}`}
                    >
                      {columnLabel(column.name)}
                      {sorted &&
                        (sorted.ascending ? <ArrowUp className="size-3" aria-hidden /> : <ArrowDown className="size-3" aria-hidden />)}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {visible.map((row, index) => (
              <tr key={index} className="border-b last:border-b-0 hover:bg-hover">
                {columns.map((column) => (
                  <td
                    key={column.name}
                    className={`px-3 py-1.5 whitespace-nowrap ${column.type === "number" ? "text-right font-mono" : ""}`}
                  >
                    {formatValue(row[column.name], column)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {visible.length === 0 && (
          <p className="p-6 text-center text-[13px] text-muted">
            {rows.length === 0 ? "The query ran and returned no rows." : "No rows match the filter."}
          </p>
        )}
      </div>
    </section>
  );
}

const CLAUSES = /^(FROM|WHERE|GROUP BY|ORDER BY|HAVING|LIMIT|LEFT JOIN|RIGHT JOIN|FULL JOIN|INNER JOIN|CROSS JOIN|JOIN|UNION)\b/i;
const KEYWORDS = new Set(
  "select from where group order by having limit offset join left right inner outer full cross on and or not in is null as with case when then else end distinct union all over partition asc desc between like ilike exists filter interval date nulls last first".split(" "),
);

/** Puts each top-level clause of a one-line statement on its own line. */
function layoutSql(sql: string) {
  if (sql.trim().split("\n").length > 2) return sql;
  let depth = 0;
  let output = "";
  for (let i = 0; i < sql.length; i++) {
    const char = sql[i];
    if (char === "'") {
      const end = sql.indexOf("'", i + 1);
      const stop = end === -1 ? sql.length : end + 1;
      output += sql.slice(i, stop);
      i = stop - 1;
      continue;
    }
    if (char === "(") depth++;
    if (char === ")") depth--;
    const match = depth === 0 && /\s/.test(sql[i - 1] ?? "") ? CLAUSES.exec(sql.slice(i)) : null;
    if (match) {
      output = `${output.trimEnd()}\n${match[0]}`;
      i += match[0].length - 1;
      continue;
    }
    output += char;
  }
  return output.replace(/\n{2,}/g, "\n");
}

function HighlightedSql({ sql }: { sql: string }) {
  const parts = sql.split(/('(?:[^']|'')*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_]+\b)/);
  return parts.map((part, index) => {
    if (part.startsWith("'")) return <span key={index} className="text-[#b45309]">{part}</span>;
    if (/^\d/.test(part)) return <span key={index} className="text-[#047857]">{part}</span>;
    if (KEYWORDS.has(part.toLowerCase())) return <span key={index} className="font-semibold text-accent">{part}</span>;
    return part;
  });
}

function SqlInspector({ response }: { response: OkResponse }) {
  const [open, setOpen] = useState(true);
  const [copied, setCopied] = useState(false);
  const { meta, spec } = response;
  const sql = layoutSql(response.sql);

  const copy = async () => {
    await navigator.clipboard.writeText(sql);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <section className="card overflow-hidden" aria-label="SQL inspector">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="flex items-center gap-1.5 text-[13px] font-semibold"
        >
          <ChevronRight className={`size-3.5 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
          SQL
        </button>
        {meta.readOnlyVerified && (
          <span className="flex items-center gap-1 rounded-full border border-ok/40 px-2 py-0.5 text-xs font-medium text-ok-ink">
            <ShieldCheck className="size-3" aria-hidden />
            Read-Only Verified
          </span>
        )}
        <dl className="flex flex-wrap gap-x-4 font-mono text-xs text-muted">
          <div><dt className="sr-only">Latency</dt><dd>{meta.latencyMs} ms</dd></div>
          <div><dt className="sr-only">Self-correction retries</dt><dd>{meta.retries} {meta.retries === 1 ? "retry" : "retries"}</dd></div>
          <div><dt className="sr-only">Rows returned</dt><dd>{meta.rowCount} {meta.rowCount === 1 ? "row" : "rows"}</dd></div>
          <div><dt className="sr-only">SQL source</dt><dd>{meta.modelUsed ?? (meta.cached ? "verified starter" : "typed SQL")}{meta.cached && meta.modelUsed === null ? "" : meta.cached ? " (cached)" : ""}</dd></div>
        </dl>
        <button type="button" className="button ml-auto" onClick={copy}>
          {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      {open && (
        <div className="border-t bg-panel">
          <p className="px-4 pt-3 text-[13px] text-muted">{spec.explanation}</p>
          <pre className="overflow-x-auto px-4 py-3 font-mono text-xs leading-relaxed whitespace-pre-wrap">
            <code>
              <HighlightedSql sql={sql} />
            </code>
          </pre>
        </div>
      )}
    </section>
  );
}

const VIEWS = ["Chart", "Table", "Split"] as const;

function Answer({ response }: { response: OkResponse }) {
  const [view, setView] = useState<(typeof VIEWS)[number]>("Split");
  const { spec, columns, rows } = response;
  const chart = useMemo(() => resolveChart(spec, columns, rows), [spec, columns, rows]);
  const drawable = chart.type !== "table";
  const showChart = drawable && view !== "Table";
  const showTable = !drawable || view !== "Chart";

  return (
    <>
      <InsightStrip response={response} />
      {drawable && (
        <div className="flex justify-end">
          <div className="flex rounded-md border p-0.5" role="group" aria-label="Result view">
            {VIEWS.map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setView(option)}
                aria-pressed={view === option}
                className={`rounded px-3 py-1 text-xs font-medium ${view === option ? "bg-hover text-ink" : "text-muted hover:text-ink"}`}
              >
                {option}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className={`grid gap-4 ${showChart && showTable ? "2xl:grid-cols-[3fr_2fr]" : ""}`}>
        {showChart && (
          <section className="card min-w-0 p-4" aria-label={`Chart: ${spec.title}`}>
            <ResultChart chart={chart} columns={columns} />
          </section>
        )}
        {showTable && <DataTable columns={columns} rows={rows} title={spec.title} />}
      </div>
      <SqlInspector response={response} />
    </>
  );
}

const RULE_NAMES: Record<string, string> = {
  write_or_admin_command: "Write or admin command",
  multiple_statements: "Stacked statements",
  sql_comment: "SQL comment",
  system_catalog: "System catalog access",
  forbidden_function: "Forbidden function",
  row_lock: "Row lock",
  recursive_query: "Recursive query",
  not_a_select: "Not a SELECT",
  unreadable_sql: "Unreadable SQL",
  unsafe_limit: "Unsafe row limit",
  unknown_table: "Unknown table",
  unsupported_function: "Unsupported function",
  database_permission: "Database permission",
  read_only_transaction: "Read-only transaction",
};

function BlockCard({ response }: { response: BlockedResponse }) {
  const byDatabase = ["database_permission", "read_only_transaction"].includes(response.ruleTriggered);
  const term = "text-xs font-semibold tracking-wider text-muted uppercase";
  return (
    <section className="card overflow-hidden border-danger/40 border-l-4 border-l-danger" role="alert">
      <header className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
        <ShieldAlert className="size-4 text-danger" aria-hidden />
        <h2 className="font-semibold text-danger">Query blocked by security guardrail</h2>
        <span className="ml-auto font-mono text-xs text-muted">{response.meta.latencyMs} ms</span>
      </header>
      <dl className="grid gap-4 p-4">
        <div>
          <dt className={term}>Attempted query</dt>
          <dd className="mt-1 overflow-x-auto rounded-md border bg-panel px-3 py-2 font-mono text-xs whitespace-pre-wrap">
            {response.attemptedQuery}
          </dd>
        </div>
        <div>
          <dt className={term}>Rule triggered</dt>
          <dd className="mt-1">
            <span className="font-medium">{RULE_NAMES[response.ruleTriggered] ?? response.ruleTriggered}</span>{" "}
            <span className="font-mono text-xs text-muted">{response.ruleTriggered}</span>
          </dd>
          <dd className="text-[13px] text-muted">{response.reason}</dd>
        </div>
        <div>
          <dt className={term}>Database state</dt>
          <dd className="mt-1 text-[13px]">
            Untouched.{" "}
            {byDatabase
              ? "PostgreSQL refused the statement and the transaction was rolled back."
              : "The statement was rejected before it was sent to PostgreSQL. The app also connects with a read-only role inside a read-only transaction."}
          </dd>
        </div>
      </dl>
    </section>
  );
}

function Notice({ response, onRun, onRetry }: { response: MessageResponse; onRun: (q: string) => void; onRetry: () => void }) {
  const titles = { unanswerable: "Not in this dataset", rate_limited: "Rate limit reached", error: "That did not work" };
  return (
    <section className="card p-5">
      <h2 className="font-semibold">{titles[response.status]}</h2>
      <p className="mt-1 text-[13px] text-muted">{response.message}</p>
      <div className="mt-4 flex flex-wrap gap-2">
        {response.status !== "unanswerable" && (
          <button type="button" className="button" onClick={onRetry}>
            <RotateCcw className="size-3.5" aria-hidden />
            Try again
          </button>
        )}
        {STARTERS.slice(0, 3).map((starter) => (
          <button key={starter.id} type="button" className="button" onClick={() => onRun(starter.question)}>
            {starter.label}
          </button>
        ))}
      </div>
    </section>
  );
}

export function Results({ response, onRun, onRetry }: { response: QueryResponse; onRun: (q: string) => void; onRetry: () => void }) {
  if (response.status === "ok") return <Answer response={response} />;
  if (response.status === "blocked") return <BlockCard response={response} />;
  return <Notice response={response} onRun={onRun} onRetry={onRetry} />;
}
