/**
 * The five starter questions. Their SQL is hand-written and runs live, so they
 * work even when the language model is unavailable. `demoSnapshot.json` holds
 * rows captured by `npm run seed`, shown only if the database cannot be reached.
 */
import type { ChartSpec, Column, Row } from "@/lib/format";
import snapshots from "@/lib/demoSnapshot.json";

export type Starter = { id: string; label: string; question: string; sql: string; spec: ChartSpec };
export type Snapshot = { capturedAt: string; columns: Column[]; rows: Row[] };

const NET_LINE = "oi.quantity * oi.unit_price * (1 - oi.discount_pct / 100)";

export const STARTERS: Starter[] = [
  {
    id: "monthly-revenue",
    label: "Monthly revenue and order trend",
    question: "How have monthly revenue and order count moved over the last 12 months?",
    sql: `SELECT date_trunc('month', order_date)::date AS month,
       ROUND(SUM(total_amount), 2) AS revenue_usd,
       COUNT(*) AS orders
FROM orders
WHERE status = 'completed'
GROUP BY 1
ORDER BY 1
LIMIT 100`,
    spec: {
      title: "Monthly revenue",
      chartType: "line",
      xKey: "month",
      yKey: "revenue_usd",
      explanation: "Sums completed order totals and counts completed orders for each calendar month.",
      note: "Revenue counts completed orders only, so refunds and pending orders are excluded.",
    },
  },
  {
    id: "top-margin-products",
    label: "Top 5 products by profit margin",
    question: "Which 5 products have the highest profit margin?",
    sql: `SELECT p.name AS product,
       ROUND(100.0 * SUM(${NET_LINE} - oi.quantity * p.unit_cost) / NULLIF(SUM(${NET_LINE}), 0), 1) AS margin_pct,
       ROUND(SUM(${NET_LINE} - oi.quantity * p.unit_cost), 2) AS profit_usd
FROM order_items oi
JOIN orders o ON o.id = oi.order_id
JOIN products p ON p.id = oi.product_id
WHERE o.status = 'completed'
GROUP BY p.name
ORDER BY margin_pct DESC
LIMIT 5`,
    spec: {
      title: "Top 5 products by profit margin",
      chartType: "bar",
      xKey: "product",
      yKey: "margin_pct",
      explanation: "Compares profit with net sales for each product across completed orders.",
      note: "A high margin does not mean high profit, so check the profit column alongside it.",
    },
  },
  {
    id: "region-segment",
    label: "Revenue by region and segment",
    question: "How does revenue break down by region and customer segment?",
    sql: `SELECT r.name AS region,
       c.segment,
       ROUND(SUM(o.total_amount), 2) AS revenue_usd
FROM orders o
JOIN customers c ON c.id = o.customer_id
JOIN regions r ON r.id = c.region_id
WHERE o.status = 'completed'
GROUP BY r.name, c.segment
ORDER BY SUM(SUM(o.total_amount)) OVER (PARTITION BY r.name) DESC, r.name, c.segment
LIMIT 100`,
    spec: {
      title: "Revenue by region and segment",
      chartType: "bar",
      xKey: "region",
      yKey: "revenue_usd",
      seriesKey: "segment",
      explanation: "Totals completed revenue for every region and customer segment pair.",
      note: "Segment mix explains much of the difference between regions.",
    },
  },
  {
    id: "retention-churn",
    label: "Customer retention vs. churn",
    question: "What is the customer retention rate compared with the churn rate by segment?",
    sql: `SELECT segment,
       ROUND(100.0 * COUNT(*) FILTER (WHERE churned) / COUNT(*), 1) AS churn_rate_pct,
       ROUND(100.0 * COUNT(*) FILTER (WHERE NOT churned) / COUNT(*), 1) AS retention_rate_pct,
       COUNT(*) AS customers
FROM customers
GROUP BY segment
ORDER BY churn_rate_pct DESC
LIMIT 100`,
    spec: {
      title: "Retention and churn by segment",
      chartType: "bar",
      xKey: "segment",
      yKey: "churn_rate_pct",
      compareKeys: ["retention_rate_pct"],
      explanation: "Splits each segment's customers into those who churned and those retained.",
      note: "Churn is a current flag on each customer, not a rate over a time window.",
    },
  },
  {
    id: "refund-rate",
    label: "Refund rate by product category",
    question: "What is the refund rate for each product category?",
    sql: `SELECT p.category,
       ROUND(100.0 * COUNT(DISTINCT o.id) FILTER (WHERE o.status = 'refunded') / COUNT(DISTINCT o.id), 1) AS refund_rate_pct,
       COUNT(DISTINCT o.id) AS orders
FROM order_items oi
JOIN orders o ON o.id = oi.order_id
JOIN products p ON p.id = oi.product_id
WHERE o.status <> 'pending'
GROUP BY p.category
ORDER BY refund_rate_pct DESC
LIMIT 100`,
    spec: {
      title: "Refund rate by category",
      chartType: "bar",
      xKey: "category",
      yKey: "refund_rate_pct",
      explanation: "Share of settled orders containing each category that ended in a refund.",
      note: "An order with several categories counts once in each of them.",
    },
  },
];

const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function findStarter(question: string): Starter | undefined {
  const wanted = normalize(question);
  return STARTERS.find(
    (starter) => normalize(starter.question) === wanted || normalize(starter.label) === wanted,
  );
}

export const snapshotFor = (id: string): Snapshot | undefined =>
  (snapshots as Record<string, Snapshot>)[id];
