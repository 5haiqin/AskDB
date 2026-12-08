import { describe, expect, it } from "vitest";
import { buildInsight, columnLabel, formatValue, resolveChart, toCsv, type ChartSpec, type Column } from "@/lib/format";

const spec = (over: Partial<ChartSpec>): ChartSpec => ({
  title: "t",
  chartType: "bar",
  xKey: "name",
  yKey: "revenue_usd",
  explanation: "",
  note: "",
  ...over,
});

const columns: Column[] = [
  { name: "name", type: "text" },
  { name: "revenue_usd", type: "number" },
];

describe("formatting", () => {
  it("labels columns without unit suffixes", () => {
    expect(columnLabel("revenue_usd")).toBe("Revenue");
    expect(columnLabel("refund_rate_pct")).toBe("Refund rate");
  });

  it("formats by unit", () => {
    expect(formatValue(1234567, columns[1])).toBe("$1,234,567");
    expect(formatValue(12.5, { name: "x_usd", type: "number" })).toBe("$12.50");
    expect(formatValue(12.345, { name: "margin_pct", type: "number" })).toBe("12.3%");
    expect(formatValue(100, { name: "margin_pct", type: "number" }, true)).toBe("100%");
    expect(formatValue(4200, { name: "orders", type: "number" })).toBe("4,200");
    expect(formatValue(2026, { name: "year", type: "number" })).toBe("2026");
    expect(formatValue(true, { name: "churned", type: "boolean" })).toBe("Yes");
    expect(formatValue("2026-11-01", { name: "month", type: "date" })).toBe("Nov 2026");
    expect(formatValue("2026-11-14 00:00:00+00", { name: "order_date", type: "date" })).toBe("Nov 14, 2026");
    expect(formatValue("2026-10-01", { name: "quarter_date", type: "date" })).toBe("Q4 2026");
  });
});

describe("computed insight", () => {
  it("names the leader and totals additive measures", () => {
    const insight = buildInsight(spec({}), columns, [
      { name: "Alpha", revenue_usd: 100 },
      { name: "Beta", revenue_usd: 300 },
    ]);
    expect(insight.headline).toBe("Beta has the highest revenue at $300.");
    expect(insight.metrics).toContainEqual({ label: "Total revenue", value: "$400" });
  });

  it("does not total percentages", () => {
    const insight = buildInsight(
      spec({ yKey: "margin_pct" }),
      [columns[0], { name: "margin_pct", type: "number" }],
      [
        { name: "Alpha", margin_pct: 40 },
        { name: "Beta", margin_pct: 60 },
      ],
    );
    expect(insight.metrics.some((metric) => metric.label.startsWith("Total"))).toBe(false);
  });

  it("compares the last two periods of a time series", () => {
    const insight = buildInsight(
      spec({ xKey: "month", chartType: "line" }),
      [{ name: "month", type: "date" }, columns[1]],
      [
        { month: "2026-11-01", revenue_usd: 150 },
        { month: "2026-10-01", revenue_usd: 100 },
      ],
    );
    expect(insight.headline).toBe("Revenue was $150 in Nov 2026, up 50.0% from Oct 2026.");
  });

  it("handles empty and single-value results", () => {
    expect(buildInsight(spec({}), columns, []).headline).toBe("No rows matched this question.");
    expect(buildInsight(spec({}), [columns[1]], [{ revenue_usd: 5000 }]).headline).toBe("Revenue: $5,000");
  });
});

describe("chart choice", () => {
  it("falls back to a table for one row or no numbers", () => {
    expect(resolveChart(spec({}), columns, [{ name: "a", revenue_usd: 1 }]).type).toBe("table");
    expect(resolveChart(spec({}), [columns[0]], [{ name: "a" }, { name: "b" }]).type).toBe("table");
  });

  it("turns a crowded pie into bars", () => {
    const rows = Array.from({ length: 8 }, (_, i) => ({ name: `n${i}`, revenue_usd: i + 1 }));
    expect(resolveChart(spec({ chartType: "pie" }), columns, rows).type).toBe("bar");
  });

  it("pivots a second grouping into stacked series", () => {
    const chart = resolveChart(
      spec({ seriesKey: "segment" }),
      [columns[0], { name: "segment", type: "text" }, columns[1]],
      [
        { name: "North", segment: "SMB", revenue_usd: 1 },
        { name: "North", segment: "Enterprise", revenue_usd: 2 },
        { name: "South", segment: "SMB", revenue_usd: 3 },
      ],
    );
    expect(chart.series).toEqual(["SMB", "Enterprise"]);
    expect(chart.data[0]).toEqual({ name: "North", SMB: 1, Enterprise: 2 });
    expect(chart.stacked).toBe(true);
  });
});

describe("csv", () => {
  it("escapes quotes and commas and defuses formulas", () => {
    const csv = toCsv(columns, [
      { name: 'Say "hi", ok', revenue_usd: -5 },
      { name: "=SUM(A1)", revenue_usd: null },
    ]);
    expect(csv).toBe('name,revenue_usd\r\n"Say ""hi"", ok",-5\r\n\'=SUM(A1),');
  });
});
