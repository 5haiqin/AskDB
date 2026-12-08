"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { columnLabel, formatValue, type Column, type ResolvedChart, type Row } from "@/lib/format";

const PALETTE = ["#334155", "#4f46e5", "#d97706", "#10b981", "#94a3b8", "#a5b4fc"];
const AXIS = { tick: { fill: "#64748b", fontSize: 11, fontFamily: "var(--font-jetbrains)" }, tickLine: false };
const HEIGHT = 320;

type TooltipProps = {
  active?: boolean;
  payload?: { name?: string; value?: number; color?: string; payload?: Row }[];
  chart: ResolvedChart;
  columns: Column[];
};

function ChartTooltip({ active, payload, chart, columns }: TooltipProps) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload ?? {};
  const single = chart.series.length === 1;
  // With one series, the other measures of the row are shown here instead of on a second axis.
  const extras = single
    ? columns.filter((column) => column.type === "number" && column.name !== chart.y.name)
    : [];
  const nameOf = (key: string) => (columns.some((column) => column.name === key) ? columnLabel(key) : key);

  return (
    <div className="rounded-md border bg-canvas px-3 py-2 text-xs shadow-sm">
      <p className="mb-1 font-semibold">{formatValue(row[chart.x.name], chart.x)}</p>
      {payload.map((entry) => (
        <p key={entry.name} className="flex items-center gap-2">
          <span className="size-2 rounded-sm" style={{ background: entry.color ?? PALETTE[0] }} aria-hidden />
          <span className="text-muted">{nameOf(single ? chart.y.name : String(entry.name))}</span>
          <span className="ml-auto pl-3 font-mono font-medium">{formatValue(entry.value, chart.y)}</span>
        </p>
      ))}
      {extras.map((column) => (
        <p key={column.name} className="flex items-center gap-2 pl-4">
          <span className="text-muted">{columnLabel(column.name)}</span>
          <span className="ml-auto pl-3 font-mono">{formatValue(row[column.name], column)}</span>
        </p>
      ))}
    </div>
  );
}

export default function ResultChart({ chart, columns }: { chart: ResolvedChart; columns: Column[] }) {
  const { type, x, y, series, data, stacked } = chart;
  const nameOf = (key: string) => (columns.some((column) => column.name === key) ? columnLabel(key) : key);
  const xLabel = (value: unknown) => formatValue(value as Row[string], x);
  const yLabel = (value: number) => formatValue(value, y, true);
  const tooltip = <Tooltip content={<ChartTooltip chart={chart} columns={columns} />} cursor={{ fill: "#f3f4f6" }} />;
  const legend = series.length > 1 && <Legend iconType="square" iconSize={8} wrapperStyle={{ fontSize: 12 }} />;

  if (type === "pie") {
    return (
      <ResponsiveContainer width="100%" height={HEIGHT}>
        <PieChart>
          <Pie data={data} dataKey={y.name} nameKey={x.name} innerRadius={64} outerRadius={112} stroke="#ffffff" strokeWidth={2}>
            {data.map((row, index) => (
              <Cell key={String(row[x.name])} fill={PALETTE[index % PALETTE.length]} />
            ))}
          </Pie>
          {tooltip}
          <Legend iconType="square" iconSize={8} wrapperStyle={{ fontSize: 12 }} />
        </PieChart>
      </ResponsiveContainer>
    );
  }

  if (type === "line") {
    return (
      <ResponsiveContainer width="100%" height={HEIGHT}>
        <LineChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="#e5e7eb" vertical={false} />
          <XAxis dataKey={x.name} tickFormatter={xLabel} axisLine={{ stroke: "#e5e7eb" }} minTickGap={16} {...AXIS} />
          <YAxis tickFormatter={yLabel} axisLine={false} width={56} {...AXIS} />
          {tooltip}
          {legend}
          {series.map((key, index) => (
            <Line
              key={key}
              type="linear"
              dataKey={key}
              name={nameOf(key)}
              stroke={PALETTE[series.length === 1 ? 1 : index % PALETTE.length]}
              strokeWidth={2}
              dot={{ r: 2.5 }}
              activeDot={{ r: 4 }}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    );
  }

  // Many or long category names read better as horizontal bars.
  const horizontal = x.type !== "date" && (data.length > 6 || data.some((row) => String(row[x.name]).length > 14));
  const height = horizontal ? Math.max(HEIGHT, data.length * (stacked || series.length === 1 ? 30 : 44)) : HEIGHT;

  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} layout={horizontal ? "vertical" : "horizontal"} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
        <CartesianGrid stroke="#e5e7eb" vertical={horizontal} horizontal={!horizontal} />
        {horizontal ? (
          <>
            <XAxis type="number" tickFormatter={yLabel} axisLine={false} {...AXIS} />
            <YAxis type="category" dataKey={x.name} tickFormatter={xLabel} axisLine={{ stroke: "#e5e7eb" }} width={128} interval={0} {...AXIS} />
          </>
        ) : (
          <>
            <XAxis dataKey={x.name} tickFormatter={xLabel} axisLine={{ stroke: "#e5e7eb" }} {...AXIS} />
            <YAxis tickFormatter={yLabel} axisLine={false} width={56} {...AXIS} />
          </>
        )}
        {tooltip}
        {legend}
        {series.map((key, index) => (
          <Bar
            key={key}
            dataKey={key}
            name={nameOf(key)}
            stackId={stacked ? "stack" : undefined}
            fill={PALETTE[index % PALETTE.length]}
            maxBarSize={48}
          />
        ))}
      </BarChart>
    </ResponsiveContainer>
  );
}
