"use client";

import { useEffect, useRef, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { columnLabel, formatValue, unitOf, type Column, type ResolvedChart, type Row } from "@/lib/format";

export type ChartKind = "bar" | "line" | "area" | "pie";

const SERIES = [1, 2, 3, 4, 5, 6].map((index) => `var(--series-${index})`);
const TICK = { fill: "var(--muted)", fontSize: 11, fontFamily: "var(--font-jetbrains)" };
const LABEL = { fill: "var(--ink)", fontSize: 11, fontWeight: 500, fontFamily: "var(--font-jetbrains)" };
const AXIS_LINE = { stroke: "var(--line)" };
const HEIGHT = 300;
/** Width of one character of 11px JetBrains Mono. */
const CHAR = 6.7;
/** A value label needs about this much horizontal room to sit beside its neighbours. */
const LABEL_ROOM = 46;

const truncate = (text: string, max: number) => (text.length > max ? `${text.slice(0, Math.max(max - 1, 1))}…` : text);
const num = (value: Row[string] | undefined) => (typeof value === "number" ? value : 0);

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

type TickProps = { x?: number | string; y?: number | string; payload?: { value: unknown } };

/** Category label that is shortened to fit, with the full text on hover. */
function categoryTick(format: (value: unknown) => string, max: number, side: "left" | "bottom") {
  return function CategoryTick({ x = 0, y = 0, payload }: TickProps) {
    const full = format(payload?.value);
    return (
      <text
        x={x}
        y={y}
        dy={side === "left" ? 4 : 12}
        textAnchor={side === "left" ? "end" : "middle"}
        {...TICK}
      >
        <title>{full}</title>
        {truncate(full, max)}
      </text>
    );
  };
}

type PointProps = { x?: number | string; y?: number | string; value?: unknown; index?: number };

/** Value beside a line point: below it in a dip, above it otherwise, so the line does not cross the text. */
function pointLabel(dips: boolean[], style: typeof LABEL) {
  return function PointLabel({ x = 0, y = 0, value, index = 0 }: PointProps) {
    return (
      <text x={x} y={Number(y) + (dips[index] ? 19 : -10)} textAnchor="middle" {...style}>
        {String(value ?? "")}
      </text>
    );
  };
}

type TooltipProps = {
  active?: boolean;
  payload?: { name?: string; value?: number; color?: string; dataKey?: string; payload?: Row }[];
  chart: ResolvedChart;
  columns: Column[];
};

function ChartTooltip({ active, payload, chart, columns }: TooltipProps) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload ?? {};
  const single = chart.series.length === 1;
  // With one series, the other measures of the row are shown here instead of on a second axis.
  const extras = single ? columns.filter((column) => column.type === "number" && column.name !== chart.y.name) : [];
  const nameOf = (key: string) => (columns.some((column) => column.name === key) ? columnLabel(key) : key);

  return (
    <div className="min-w-40 rounded-lg bg-[var(--tip)] px-3 py-2 text-xs text-[var(--tip-ink)] shadow-lg">
      <p className="mb-1 font-semibold">{formatValue(row[chart.x.name], chart.x)}</p>
      {payload.map((entry) => (
        <p key={String(entry.dataKey ?? entry.name)} className="flex items-center gap-2">
          {!single && <span className="size-2 rounded-sm" style={{ background: entry.color }} aria-hidden />}
          <span className="text-[var(--tip-muted)]">{nameOf(single ? chart.y.name : String(entry.name))}</span>
          <span className="ml-auto pl-3 font-mono font-semibold">{formatValue(entry.value, chart.y)}</span>
        </p>
      ))}
      {extras.map((column) => (
        <p key={column.name} className="flex items-center gap-2">
          <span className="text-[var(--tip-muted)]">{columnLabel(column.name)}</span>
          <span className="ml-auto pl-3 font-mono">{formatValue(row[column.name], column)}</span>
        </p>
      ))}
    </div>
  );
}

function Legend({ items }: { items: { name: string; color: string }[] }) {
  return (
    <ul className="mb-1 flex flex-wrap justify-end gap-x-4 gap-y-1 text-xs text-muted">
      {items.map((item) => (
        <li key={item.name} className="flex items-center gap-1.5">
          <span className="size-2 rounded-sm" style={{ background: item.color }} aria-hidden />
          {item.name}
        </li>
      ))}
    </ul>
  );
}

type Props = { chart: ResolvedChart; columns: Column[]; kind: ChartKind };

export default function ResultChart({ chart, columns, kind }: Props) {
  const { x, y, series, data, stacked } = chart;
  const [ref, width] = useWidth();
  const single = series.length === 1;
  const nameOf = (key: string) => (columns.some((column) => column.name === key) ? columnLabel(key) : key);
  const xText = (value: unknown) => formatValue(value as Row[string], x);
  const axisValue = (value: number) => formatValue(value, y, true);
  // Percentages keep one decimal so a label matches the table; large values are shortened.
  const valueText = (value: number) => formatValue(value, y, unitOf(y.name) !== "pct");

  // Many or long category names read better as horizontal bars.
  const horizontal =
    kind === "bar" &&
    x.type !== "date" &&
    (data.length > 6 || width < 480 || data.some((row) => String(row[x.name]).length > 14));

  const top = data.reduce((best, row, index) => (num(row[y.name]) > num(data[best][y.name]) ? index : best), 0);
  const band = (width - 72) / Math.max(data.length, 1);
  const barsPerBand = stacked ? 1 : series.length;
  const roomForAll = horizontal || band / barsPerBand >= LABEL_ROOM;
  // Crowded columns get slightly smaller text so neighbouring values do not touch.
  const label = { ...LABEL, fontSize: !horizontal && band / barsPerBand < 56 ? 10 : 11 };

  // `__label` holds the text drawn beside a mark. When space is tight only the peak and the last point keep one.
  const labelled = data.map((row, index) => {
    const extra: Row = {};
    if (stacked) extra.__total = valueText(series.reduce((sum, key) => sum + num(row[key]), 0));
    for (const key of series) {
      const keep = roomForAll || (single && (index === top || index === data.length - 1));
      extra[`__${key}`] = keep && typeof row[key] === "number" ? valueText(row[key]) : "";
    }
    return { ...row, ...extra };
  });

  const tooltip = (
    <Tooltip
      content={<ChartTooltip chart={chart} columns={columns} />}
      cursor={kind === "bar" ? { fill: "var(--hover)", stroke: "none" } : { stroke: "var(--bar-muted)", strokeDasharray: "3 3" }}
      animationDuration={150}
      wrapperStyle={{ outline: "none" }}
    />
  );

  let height = HEIGHT;
  let plot: React.ReactElement;

  if (kind === "pie") {
    plot = (
      <PieChart>
        <Pie
          data={labelled}
          dataKey={y.name}
          nameKey={x.name}
          innerRadius={62}
          outerRadius={104}
          stroke="var(--card)"
          strokeWidth={2}
        >
          {data.map((row, index) => (
            <Cell key={String(row[x.name])} fill={SERIES[index % SERIES.length]} />
          ))}
          <LabelList dataKey={`__${y.name}`} position="outside" offset={10} {...label} />
        </Pie>
        {tooltip}
      </PieChart>
    );
  } else if (kind === "bar") {
    const longest = Math.max(...data.map((row) => xText(row[x.name]).length));
    const axisWidth = Math.round(Math.min(Math.max(longest * CHAR + 16, 64), Math.min(176, width * 0.42)));
    if (horizontal) height = Math.max(HEIGHT, data.length * Math.max(40, barsPerBand * 24 + 14));
    const domain: [(min: number) => number, (max: number) => number] = [
      (min) => Math.min(0, min),
      (max) => Math.max(0, max),
    ];
    const hasNegative = data.some((row) => series.some((key) => num(row[key]) < 0));
    const round = horizontal ? ([0, 6, 6, 0] as const) : ([6, 6, 0, 0] as const);

    plot = (
      <BarChart
        data={labelled}
        layout={horizontal ? "vertical" : "horizontal"}
        margin={{ top: 20, right: horizontal ? 64 : 12, bottom: 0, left: 4 }}
        barGap={2}
      >
        <CartesianGrid stroke="var(--line)" vertical={false} horizontal={!horizontal} />
        {horizontal ? (
          <>
            {/* A negative value is written left of its bar, so it needs room before the category names. */}
            <XAxis type="number" domain={domain} padding={{ left: hasNegative ? 56 : 0 }} hide />
            <YAxis
              type="category"
              dataKey={x.name}
              width={axisWidth}
              interval={0}
              tickLine={false}
              axisLine={AXIS_LINE}
              tick={categoryTick(xText, Math.floor((axisWidth - 10) / CHAR), "left")}
            />
          </>
        ) : (
          <>
            <XAxis
              dataKey={x.name}
              tickLine={false}
              axisLine={AXIS_LINE}
              minTickGap={8}
              interval={x.type === "date" ? "preserveStartEnd" : 0}
              tick={categoryTick(xText, x.type === "date" ? 12 : Math.max(Math.floor(band / CHAR), 4), "bottom")}
            />
            <YAxis tickFormatter={axisValue} tickLine={false} axisLine={false} width={56} tick={TICK} />
          </>
        )}
        {tooltip}
        {series.map((key, index) => {
          const isLast = index === series.length - 1;
          return (
            <Bar
              key={key}
              dataKey={key}
              name={nameOf(key)}
              stackId={stacked ? "stack" : undefined}
              fill={single ? "var(--bar-muted)" : SERIES[index % SERIES.length]}
              radius={stacked && !isLast ? 0 : [...round]}
              stroke={stacked ? "var(--card)" : undefined}
              strokeWidth={stacked ? 1 : 0}
              barSize={horizontal ? 24 : Math.max(Math.min(32, Math.floor((band - 10) / barsPerBand)), 4)}
            >
              {/* One series: the leader takes the accent so it reads first. */}
              {single && data.map((row, i) => <Cell key={i} fill={i === top ? "var(--series-1)" : "var(--bar-muted)"} />)}
              {!stacked && roomForAll && <LabelList dataKey={`__${key}`} position={horizontal ? "right" : "top"} {...label} />}
              {!stacked && !roomForAll && single && <LabelList dataKey={`__${key}`} position="top" {...label} />}
              {stacked && isLast && roomForAll && <LabelList dataKey="__total" position={horizontal ? "right" : "top"} {...label} />}
            </Bar>
          );
        })}
      </BarChart>
    );
  } else {
    const Chart = kind === "area" ? AreaChart : LineChart;
    const dips = data.map((row, index) => {
      const value = num(row[y.name]);
      const neighbours = [data[index - 1], data[index + 1]].filter(Boolean).map((other) => num(other[y.name]));
      return neighbours.every((other) => value < other);
    });
    plot = (
      <Chart data={labelled} margin={{ top: 22, right: 32, bottom: 0, left: 4 }}>
        <CartesianGrid stroke="var(--line)" vertical={false} />
        <XAxis
          dataKey={x.name}
          tickLine={false}
          axisLine={AXIS_LINE}
          minTickGap={8}
          // Category names are centred on their point, so the end points need half a slot of room.
          padding={x.type === "date" ? { left: 12 } : { left: band / 2, right: Math.max(band / 2 - 24, 0) }}
          interval={x.type !== "date" && data.length <= 8 ? 0 : "preserveStartEnd"}
          tick={categoryTick(xText, x.type === "date" ? 12 : Math.max(Math.floor(band / CHAR), 4), "bottom")}
        />
        <YAxis tickFormatter={axisValue} tickLine={false} axisLine={false} width={56} tick={TICK} />
        {tooltip}
        {series.map((key, index) => {
          const color = SERIES[index % SERIES.length];
          const shared = {
            dataKey: key,
            name: nameOf(key),
            type: "linear" as const,
            stroke: color,
            strokeWidth: 2,
            dot: { r: 3, fill: color, stroke: "var(--card)", strokeWidth: 1.5 },
            activeDot: { r: 5, stroke: "var(--card)", strokeWidth: 2 },
          };
          const labels = single && <LabelList dataKey={`__${key}`} content={pointLabel(dips, label)} />;
          return kind === "area" ? (
            <Area key={key} {...shared} fill={color} fillOpacity={0.12} stackId={stacked ? "stack" : undefined}>
              {labels}
            </Area>
          ) : (
            <Line key={key} {...shared}>
              {labels}
            </Line>
          );
        })}
      </Chart>
    );
  }

  const legendItems =
    kind === "pie"
      ? data.map((row, index) => ({ name: xText(row[x.name]), color: SERIES[index % SERIES.length] }))
      : single
        ? []
        : series.map((key, index) => ({ name: nameOf(key), color: SERIES[index % SERIES.length] }));

  return (
    <div ref={ref} className="min-w-0">
      {legendItems.length > 0 && <Legend items={legendItems} />}
      <ResponsiveContainer width="100%" height={height}>
        {plot}
      </ResponsiveContainer>
    </div>
  );
}
