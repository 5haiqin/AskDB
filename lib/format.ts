/** Shared types and pure presentation logic, used by both the server and the browser. */

export const TABLES = ["regions", "customers", "products", "orders", "order_items"] as const;

export type ChartType = "bar" | "line" | "pie" | "table";
export type ColumnType = "number" | "date" | "text" | "boolean";
export type Column = { name: string; type: ColumnType };
export type Value = string | number | boolean | null;
export type Row = Record<string, Value>;
export type Stage = "schema" | "sql" | "guardrails" | "query";

export type ChartSpec = {
  title: string;
  chartType: ChartType;
  xKey: string;
  yKey: string;
  seriesKey?: string;
  /** Further measures, in the same unit as yKey, drawn beside it. */
  compareKeys?: string[];
  explanation: string;
  /** One sentence on how to read the metric. Never contains figures. */
  note: string;
};

export type Insight = { headline: string; metrics: { label: string; value: string }[] };

export type Meta = {
  latencyMs: number;
  retries: number;
  rowCount: number;
  cached: boolean;
  modelUsed: string | null;
  /** True only when PostgreSQL itself reported a read-only transaction. */
  readOnlyVerified: boolean;
  source: "live" | "snapshot" | "none";
};

export type OkResponse = {
  status: "ok";
  question: string;
  sql: string;
  spec: ChartSpec;
  columns: Column[];
  rows: Row[];
  insight: Insight;
  meta: Meta;
};

export type BlockedResponse = {
  status: "blocked";
  blocked: true;
  reason: string;
  ruleTriggered: string;
  attemptedQuery: string;
  meta: Meta;
};

export type MessageResponse = {
  status: "unanswerable" | "rate_limited" | "error";
  message: string;
  meta: Meta;
};

export type QueryResponse = OkResponse | BlockedResponse | MessageResponse;

export type TableInfo = {
  name: string;
  rowCount: number;
  columns: { name: string; type: string; primaryKey: boolean; references: string | null }[];
};

export type HealthResponse = {
  status: "ok" | "degraded";
  ready: boolean;
  database: { connected: boolean; latencyMs: number | null; readOnlyRole: boolean };
  llm: { configured: boolean; model: string };
  totalRows: number;
  tables: TableInfo[];
};

const MAX_RESULT_ROWS = 100;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const unitOf = (name: string) =>
  /_usd$/i.test(name) ? "usd" : /_pct$/i.test(name) ? "pct" : "plain";

export function columnLabel(name: string) {
  const words = name.replace(/_(usd|pct)$/i, "").replace(/_/g, " ").trim() || name;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function formatDate(value: string, columnName: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return value;
  const [, year, month, day] = match;
  const name = MONTHS[Number(month) - 1];
  if (/quarter/i.test(columnName)) return `Q${Math.ceil(Number(month) / 3)} ${year}`;
  return /month|cohort/i.test(columnName) ? `${name} ${year}` : `${name} ${Number(day)}, ${year}`;
}

export function formatValue(value: Value | undefined, column: Column, compact = false): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (column.type === "date") return formatDate(String(value), column.name);
  if (typeof value !== "number") return String(value);
  if (/(^|_)(id|year|month|quarter)$/i.test(column.name)) return String(value);

  const unit = unitOf(column.name);
  if (unit === "pct") return `${compact ? Math.round(value * 10) / 10 : value.toFixed(1)}%`;

  const options: Intl.NumberFormatOptions = compact
    ? { notation: "compact", maximumFractionDigits: 1 }
    : { maximumFractionDigits: 2 };
  if (unit === "usd") {
    const cents = !compact && !Number.isInteger(value) && Math.abs(value) < 1000;
    Object.assign(options, {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: cents ? 2 : 0,
      maximumFractionDigits: compact ? 1 : cents ? 2 : 0,
    });
  }
  return new Intl.NumberFormat("en-US", options).format(value);
}

/** Whether values of a column can meaningfully be added together. */
const isAdditive = (name: string) =>
  unitOf(name) !== "pct" && !/avg|average|median|mean|rate|ratio|price|per_|margin|share|rank|aov|year|month|_id$|^id$/i.test(name);

const num = (value: Value | undefined) => (typeof value === "number" ? value : 0);

function pickColumns(spec: ChartSpec, columns: Column[]) {
  const byName = (name?: string) => columns.find((column) => column.name === name);
  const numbers = columns.filter((column) => column.type === "number");
  const y = byName(spec.yKey)?.type === "number" ? byName(spec.yKey)! : numbers.at(0);
  const x =
    byName(spec.xKey) && byName(spec.xKey) !== y
      ? byName(spec.xKey)!
      : columns.find((column) => column !== y);
  return { x, y };
}

/** Builds the headline and callouts from the returned rows, so no figure is ever invented. */
export function buildInsight(spec: ChartSpec, columns: Column[], rows: Row[]): Insight {
  if (rows.length === 0) return { headline: "No rows matched this question.", metrics: [] };

  const { x, y } = pickColumns(spec, columns);
  const count = { label: "Rows", value: String(rows.length) };
  if (!y) return { headline: `${rows.length} ${rows.length === 1 ? "row" : "rows"} returned.`, metrics: [count] };

  const label = columnLabel(y.name);
  const lower = label.toLowerCase();
  const show = (value: number) => formatValue(value, y);

  if (rows.length === 1) {
    const others = columns
      .filter((column) => column !== y && column.type === "number")
      .slice(0, 3)
      .map((column) => ({ label: columnLabel(column.name), value: formatValue(rows[0][column.name], column) }));
    const subject = x && x.type !== "number" ? `${formatValue(rows[0][x.name], x)}: ${lower}` : label;
    return { headline: `${subject}: ${formatValue(rows[0][y.name], y)}`.replace(/: ([a-z])/, ": $1"), metrics: others };
  }
  if (!x) return { headline: `${rows.length} rows returned.`, metrics: [count] };

  const additive = isAdditive(y.name);
  const truncated = rows.length >= MAX_RESULT_ROWS;

  // Collapse repeated x values (a second grouping) when the measure can be summed.
  const groups = new Map<string, number>();
  let repeated = false;
  for (const row of rows) {
    const key = formatValue(row[x.name], x);
    if (groups.has(key)) repeated = true;
    groups.set(key, (groups.get(key) ?? 0) + num(row[y.name]));
  }

  let points = [...groups].map(([key, value]) => ({ key, value, order: key }));
  if (repeated && !additive) {
    const series = columns.find((column) => column.name === spec.seriesKey);
    points = rows.map((row) => {
      const key = series
        ? `${formatValue(row[x.name], x)} (${formatValue(row[series.name], series)})`
        : formatValue(row[x.name], x);
      return { key, value: num(row[y.name]), order: key };
    });
  }

  const highest = points.reduce((best, point) => (point.value > best.value ? point : best));
  const lowest = points.reduce((best, point) => (point.value < best.value ? point : best));
  const total = points.reduce((sum, point) => sum + point.value, 0);
  const totals = additive && !truncated ? [{ label: `Total ${lower}`, value: show(total) }] : [];
  const note = truncated ? [{ label: "Showing", value: `first ${MAX_RESULT_ROWS} rows` }] : [];

  if (x.type === "date" && !(repeated && !additive)) {
    const ordered = [...rows].sort((a, b) => String(a[x.name]).localeCompare(String(b[x.name])));
    const periods = [...new Set(ordered.map((row) => formatValue(row[x.name], x)))];
    const latest = periods.at(-1)!;
    const previous = periods.at(-2);
    const now = groups.get(latest)!;
    const before = previous ? groups.get(previous)! : 0;
    let change = "";
    if (previous && before !== 0) {
      const delta = ((now - before) / Math.abs(before)) * 100;
      change =
        Math.abs(delta) < 0.05
          ? `, unchanged from ${previous}`
          : `, ${delta > 0 ? "up" : "down"} ${Math.abs(delta).toFixed(1)}% from ${previous}`;
    }
    return {
      headline: `${label} was ${show(now)} in ${latest}${change}.`,
      metrics: [...totals, { label: `Peak (${highest.key})`, value: show(highest.value) }, ...note].slice(0, 3),
    };
  }

  return {
    headline: `${highest.key} has the highest ${lower} at ${show(highest.value)}.`,
    metrics: [...totals, { label: `Lowest (${lowest.key})`, value: show(lowest.value) }, count, ...note].slice(0, 3),
  };
}

export type ResolvedChart = {
  type: ChartType;
  x: Column;
  y: Column;
  series: string[];
  data: Row[];
  stacked: boolean;
};

/** Decides what can honestly be drawn and reshapes the rows for the chart. */
export function resolveChart(spec: ChartSpec, columns: Column[], rows: Row[]): ResolvedChart {
  const picked = pickColumns(spec, columns);
  const x = picked.x ?? columns[0];
  const y = picked.y ?? columns[0];
  const asTable: ResolvedChart = { type: "table", x, y, series: [], data: rows, stacked: false };

  if (spec.chartType === "table" || rows.length < 2 || !picked.x || !picked.y) return asTable;

  const sorted =
    x.type === "date" ? [...rows].sort((a, b) => String(a[x.name]).localeCompare(String(b[x.name]))) : rows;
  const seriesColumn = columns.find((column) => column.name === spec.seriesKey && column !== x && column !== y);

  if (seriesColumn) {
    const series = [...new Set(sorted.map((row) => String(row[seriesColumn.name])))];
    if (series.length > 4) return asTable;
    const data = new Map<string, Row>();
    for (const row of sorted) {
      const key = String(row[x.name]);
      const entry = data.get(key) ?? { [x.name]: row[x.name] };
      entry[String(row[seriesColumn.name])] = row[y.name];
      data.set(key, entry);
    }
    const type = spec.chartType === "line" ? "line" : "bar";
    return { type, x, y, series, data: [...data.values()], stacked: type === "bar" && isAdditive(y.name) };
  }

  // A repeated x without a series column would draw overlapping marks.
  if (new Set(sorted.map((row) => String(row[x.name]))).size !== sorted.length) return asTable;

  const pieIsUnsafe =
    rows.length > 6 || !isAdditive(y.name) || sorted.some((row) => num(row[y.name]) < 0);
  const compared = (spec.compareKeys ?? []).filter(
    (key) => key !== y.name && columns.some((column) => column.name === key && column.type === "number"),
  );
  const type = spec.chartType === "pie" && (pieIsUnsafe || compared.length) ? "bar" : spec.chartType;
  return { type, x, y, series: [y.name, ...compared], data: sorted, stacked: false };
}

export function toCsv(columns: Column[], rows: Row[]) {
  const cell = (value: Value | undefined) => {
    if (value === null || value === undefined) return "";
    let text = String(value);
    if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const header = columns.map((column) => cell(column.name)).join(",");
  const body = rows.map((row) => columns.map((column) => cell(row[column.name])).join(","));
  return [header, ...body].join("\r\n");
}
