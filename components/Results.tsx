"use client";

import { ArrowDown, ArrowUp, Check, ChevronRight, Copy, Download, Loader2, RotateCcw, Search, ShieldAlert, ShieldCheck } from "lucide-react";
import dynamic from "next/dynamic";
import { useMemo, useState } from "react";
import type { ChartKind } from "@/components/ResultChart";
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
import { previewedTable } from "@/lib/preview";

const ResultChart = dynamic(() => import("@/components/ResultChart"), {
  ssr: false,
  loading: () => <div className="skeleton h-[300px]" />,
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
    <div className="flex animate-rise flex-col gap-3">
      <ol className="card flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-5">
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
      <div className="card flex flex-col gap-2 p-4" aria-hidden>
        <div className="skeleton h-5 w-2/3" />
        <div className="skeleton h-3.5 w-1/2" />
      </div>
      <div className="card p-4" aria-hidden>
        <div className="skeleton h-4 w-40" />
        <div className="mt-5 flex h-64 items-end gap-3">
          {[45, 70, 55, 85, 60, 95, 75, 65].map((height, index) => (
            <div key={index} className="skeleton flex-1" style={{ height: `${height}%` }} />
          ))}
        </div>
      </div>
    </div>
  );
}

function InsightStrip({ response }: { response: OkResponse }) {
  const { insight, spec, meta, rows } = response;
  // A table preview has no meaningful "highest" value, so it says what it is instead.
  const preview = previewedTable(response.question);
  return (
    <section className="card flex flex-col gap-3 px-4 py-3 md:flex-row md:items-center md:justify-between">
      <div className="min-w-0">
        <p className="text-lg leading-snug font-semibold tracking-tight text-balance">
          {preview ? `Latest ${rows.length} rows from ${preview}` : insight.headline}
        </p>
        {!preview && spec.note && <p className="mt-0.5 text-[13px] text-muted">{spec.note}</p>}
        {meta.source === "snapshot" && (
          <p className="mt-2 inline-block rounded border px-2 py-0.5 text-xs font-medium">
            Snapshot: the database is unreachable, so these are saved rows.
          </p>
        )}
      </div>
      {!preview && insight.metrics.length > 0 && (
        <dl className="flex shrink-0 flex-wrap gap-x-5 gap-y-2 md:justify-end">
          {insight.metrics.map((metric) => (
            <div key={metric.label} className="md:border-l md:pl-4">
              <dt className="text-[11px] text-muted">{metric.label}</dt>
              <dd className="font-mono text-base font-semibold">{metric.value}</dd>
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

type Sort = { name: string; ascending: boolean } | null;

/** Sorting and filtering live here so the header's CSV export matches what the table shows. */
function useTable(columns: Column[], rows: Row[]) {
  const [sort, setSort] = useState<Sort>(null);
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

  return { sort, setSort, filter, setFilter, visible };
}

type TableProps = { columns: Column[]; total: number; table: ReturnType<typeof useTable>; fill: boolean };

function DataTable({ columns, total, table, fill }: TableProps) {
  const { sort, setSort, filter, setFilter, visible } = table;
  return (
    <section className={`flex min-h-0 flex-col ${fill ? "max-h-[420px] lg:absolute lg:inset-0 lg:max-h-none" : "max-h-[520px]"}`} aria-label="Data table">
      <label className="flex h-9 shrink-0 items-center gap-2 border-b px-3">
        <Search className="size-3.5 text-muted" aria-hidden />
        <span className="sr-only">Filter rows</span>
        <input
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Filter rows"
          className="w-full bg-transparent text-[13px] outline-none placeholder:text-muted"
        />
      </label>
      <div className="min-h-0 flex-1 overflow-auto">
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
              <tr key={index} className="border-b transition-colors last:border-b-0 hover:bg-hover">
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
            {total === 0 ? "The query ran and returned no rows." : "No rows match the filter."}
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
    if (part.startsWith("'")) return <span key={index} className="text-[var(--code-string)]">{part}</span>;
    if (/^\d/.test(part)) return <span key={index} className="text-[var(--code-number)]">{part}</span>;
    if (KEYWORDS.has(part.toLowerCase())) return <span key={index} className="font-semibold text-accent">{part}</span>;
    return part;
  });
}

function SqlInspector({ response }: { response: OkResponse }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const { meta, spec } = response;
  const sql = layoutSql(response.sql);
  const origin = meta.modelUsed
    ? `${meta.modelUsed}${meta.cached ? " (cached)" : ""}`
    : meta.cached
      ? "verified starter"
      : "typed SQL";

  const copy = async () => {
    await navigator.clipboard.writeText(sql);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <section className="card overflow-hidden" aria-label="SQL inspector">
      <div className="flex items-center gap-2 py-1.5 pr-1.5 pl-3 sm:gap-3">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="flex shrink-0 items-center gap-1.5 text-[13px] font-semibold"
        >
          <ChevronRight className={`size-3.5 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
          SQL<span className="hidden sm:inline"> Inspector</span>
        </button>
        {meta.readOnlyVerified && (
          <span className="flex shrink-0 items-center gap-1 rounded-full border border-ok/40 bg-ok/10 px-2 py-0.5 text-xs font-medium text-ok-ink">
            <ShieldCheck className="size-3" aria-hidden />
            Read-Only Verified
          </span>
        )}
        <span className="shrink-0 rounded-full border px-2 py-0.5 font-mono text-xs text-muted" title="Latency">
          {meta.latencyMs} ms
        </span>
        <span className="hidden min-w-0 truncate font-mono text-xs text-muted md:block">
          {meta.rowCount} {meta.rowCount === 1 ? "row" : "rows"} · {meta.retries} {meta.retries === 1 ? "retry" : "retries"} · {origin}
        </span>
        <button type="button" className="button ml-auto shrink-0" onClick={copy} aria-label="Copy SQL">
          {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
          <span className="hidden sm:inline">{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      {open && (
        <div className="animate-rise border-t bg-panel">
          <p className="px-4 pt-3 text-[13px] text-muted">{spec.explanation}</p>
          <pre className="max-h-72 overflow-auto px-4 py-3 font-mono text-xs leading-relaxed whitespace-pre-wrap">
            <code>
              <HighlightedSql sql={sql} />
            </code>
          </pre>
        </div>
      )}
    </section>
  );
}

type SegmentedProps<T extends string> = { label: string; options: readonly T[]; value: T; onChange: (value: T) => void };

function Segmented<T extends string>({ label, options, value, onChange }: SegmentedProps<T>) {
  return (
    <div className="flex rounded-md border bg-panel p-0.5" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option}
          type="button"
          onClick={() => onChange(option)}
          aria-pressed={value === option}
          className={`rounded px-2.5 py-0.5 text-xs font-medium capitalize transition-colors ${
            value === option ? "bg-card text-ink shadow-xs ring-1 ring-line dark:bg-hover" : "text-muted hover:text-ink"
          }`}
        >
          {option}
        </button>
      ))}
    </div>
  );
}

const VIEWS = ["Chart", "Table", "Split"] as const;
const KINDS = ["bar", "line", "area"] as const;

function Answer({ response }: { response: OkResponse }) {
  const { spec, columns, rows } = response;
  const chart = useMemo(() => resolveChart(spec, columns, rows), [spec, columns, rows]);
  const [view, setView] = useState<(typeof VIEWS)[number]>("Split");
  const [kind, setKind] = useState<ChartKind>(chart.type === "table" ? "bar" : chart.type);
  const table = useTable(columns, rows);

  const drawable = chart.type !== "table";
  const showChart = drawable && view !== "Table";
  const showTable = !drawable || view !== "Chart";
  const split = showChart && showTable;
  const preview = previewedTable(response.question);
  const title = preview ? `${preview} preview` : spec.title;
  const filename = `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "askdb"}.csv`;
  const count = table.visible.length === rows.length ? `${rows.length}` : `${table.visible.length} of ${rows.length}`;

  return (
    <div className="flex animate-rise flex-col gap-3">
      <InsightStrip response={response} />
      <SqlInspector response={response} />
      <section className="card overflow-hidden" aria-label="Results">
        <header className="flex flex-wrap items-center gap-2 border-b py-1.5 pr-1.5 pl-3">
          <h2 className="text-[13px] font-semibold">{title}</h2>
          <span className="rounded-full bg-hover px-2 py-0.5 font-mono text-[11px] text-muted">
            {count} {rows.length === 1 ? "row" : "rows"}
          </span>
          <div className="ml-auto flex items-center gap-2">
            {drawable && <Segmented label="Result view" options={VIEWS} value={view} onChange={setView} />}
            <button type="button" className="button" onClick={() => download(filename, toCsv(columns, table.visible))}>
              <Download className="size-3.5" aria-hidden />
              <span className="hidden sm:inline">Export </span>CSV
            </button>
          </div>
        </header>
        <div className={split ? "grid lg:grid-cols-12" : ""}>
          {showChart && (
            <div className={`min-w-0 ${split ? "border-b lg:col-span-7 lg:border-r lg:border-b-0" : ""}`}>
              <div className="flex h-9 items-center justify-between gap-2 border-b px-3">
                <span className="truncate text-xs text-muted">
                  {columnLabel(chart.y.name)} by {columnLabel(chart.x.name).toLowerCase()}
                </span>
                <Segmented
                  label="Chart type"
                  options={chart.type === "pie" ? (["pie", ...KINDS] as const) : KINDS}
                  value={kind}
                  onChange={setKind}
                />
              </div>
              <div className="max-h-[420px] overflow-y-auto px-3 py-2" role="img" aria-label={`${kind} chart: ${title}`}>
                <ResultChart chart={chart} columns={columns} kind={kind} />
              </div>
            </div>
          )}
          {showTable && (
            <div className={`min-w-0 ${split ? "relative lg:col-span-5" : ""}`}>
              <DataTable columns={columns} total={rows.length} table={table} fill={split} />
            </div>
          )}
        </div>
      </section>
    </div>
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
    <section className="card animate-rise overflow-hidden border-danger/40 border-l-4 border-l-danger" role="alert">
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
    <section className="card animate-rise p-5">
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
