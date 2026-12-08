/**
 * Rebuilds the sample dataset. Safe to re-run: it drops and recreates only the
 * five AskDB tables, in one transaction, from a fixed random seed.
 *
 * It also creates the read-only role the app connects with, and captures the
 * starter query snapshot.
 */
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { Pool } from "@neondatabase/serverless";
import { TABLES } from "../lib/format";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const ADMIN_URL = process.env.DATABASE_URL;
const READER_ROLE = "askdb_reader";
const DATA_START = Date.UTC(2025, 11, 1);
const DATA_END = Date.UTC(2026, 10, 30);
const DAY = 86_400_000;
const ORDER_COUNT = 1200;

/** Small deterministic generator, so every run produces the same data. */
let state = 20261130;
function random() {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const between = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)];
function weighted<T>(items: readonly T[], weight: (item: T) => number): T {
  let target = random() * items.reduce((sum, item) => sum + weight(item), 0);
  for (const item of items) {
    target -= weight(item);
    if (target <= 0) return item;
  }
  return items[items.length - 1];
}
const isoDate = (time: number) => new Date(time).toISOString().slice(0, 10);
const money = (value: number) => Math.round(value * 100) / 100;

type Segment = "Enterprise" | "SMB" | "Consumer";

const REGIONS = [
  ["US East", "United States", 7.0],
  ["US West", "United States", 8.5],
  ["Canada", "Canada", 12.0],
  ["UK and Ireland", "United Kingdom", 20.0],
  ["DACH", "Germany", 19.0],
  ["Nordics", "Sweden", 25.0],
  ["India", "India", 18.0],
  ["ANZ", "Australia", 10.0],
] as const;
const REGION_WEIGHTS = [22, 20, 10, 13, 12, 7, 10, 6];

const CATALOG: Record<string, { margin: [number, number]; refund: number; items: [string, number][] }> = {
  Software: {
    margin: [0.76, 0.88],
    refund: 0.025,
    items: [
      ["Analytics Suite License", 480], ["Team Workspace License", 240], ["Data Connector Pack", 160],
      ["Security Add-on", 190], ["Automation Engine", 320], ["Reporting Pro", 130], ["API Access Tier", 275],
    ],
  },
  Hardware: {
    margin: [0.22, 0.36],
    refund: 0.17,
    items: [
      ["Edge Gateway", 890], ["Rack Server Node", 2400], ["Network Switch 48-Port", 640],
      ["Backup Appliance", 1350], ["Wireless Access Point", 210], ["Thin Client Terminal", 380],
      ["IoT Sensor Kit", 295],
    ],
  },
  Accessories: {
    margin: [0.45, 0.62],
    refund: 0.09,
    items: [
      ["USB-C Dock", 149], ["Noise Cancelling Headset", 119], ["Mechanical Keyboard", 99],
      ["4K Webcam", 129], ["Monitor Arm", 79], ["Laptop Stand", 49], ["Cable Management Kit", 29],
    ],
  },
  Services: {
    margin: [0.34, 0.5],
    refund: 0.04,
    items: [
      ["Onboarding Package", 750], ["Priority Support Plan", 420], ["Migration Service", 1600],
      ["Managed Monitoring", 560], ["Architecture Review", 980], ["Compliance Audit", 1200],
    ],
  },
  Training: {
    margin: [0.55, 0.72],
    refund: 0.012,
    items: [
      ["Admin Certification", 350], ["Developer Bootcamp", 690], ["Analyst Workshop", 260],
      ["Self-Paced Course Bundle", 90], ["Executive Briefing", 540],
    ],
  },
};

const SEGMENTS: Record<
  Segment,
  { share: number; churn: number; orderWeight: number; quantity: [number, number]; discounts: number[] }
> = {
  Enterprise: { share: 0.13, churn: 0.1, orderWeight: 2.1, quantity: [3, 14], discounts: [10, 15, 15, 20, 25] },
  SMB: { share: 0.35, churn: 0.15, orderWeight: 1.4, quantity: [1, 6], discounts: [0, 0, 5, 10, 15] },
  Consumer: { share: 0.52, churn: 0.26, orderWeight: 0.9, quantity: [1, 2], discounts: [0, 0, 0, 0, 5, 10] },
};

const FIRST = ["Ava", "Liam", "Noah", "Mia", "Zara", "Arjun", "Priya", "Lucas", "Emma", "Omar", "Sofia", "Ethan",
  "Ingrid", "Mateo", "Hana", "Ravi", "Chloe", "Jonas", "Nia", "Daniel", "Freya", "Kabir", "Elena", "Marcus"];
const LAST = ["Patel", "Nguyen", "Fischer", "Okafor", "Larsen", "Murphy", "Sharma", "Kowalski", "Reyes", "Walker",
  "Haddad", "Lindqvist", "Tanaka", "Brown", "Schneider", "Iyer", "Campbell", "Novak"];
const COMPANY_A = ["Northwind", "Bluepeak", "Ironwood", "Brightline", "Cedar", "Harborview", "Vertex", "Summit",
  "Lumen", "Meridian", "Keystone", "Riverstone", "Falcon", "Atlas", "Granite", "Nimbus", "Orchard", "Pinnacle"];
const COMPANY_B = ["Logistics", "Labs", "Health", "Retail", "Systems", "Foods", "Energy", "Studios", "Capital",
  "Mobility", "Works", "Analytics"];

function generate() {
  const regions = REGIONS.map(([name, country, tax_rate], i) => ({ id: i + 1, name, country, tax_rate }));

  const products: { id: number; sku: string; name: string; category: string; unit_price: number; unit_cost: number }[] = [];
  for (const [category, info] of Object.entries(CATALOG)) {
    info.items.forEach(([name, price], i) => {
      const margin = info.margin[0] + random() * (info.margin[1] - info.margin[0]);
      products.push({
        id: products.length + 1,
        sku: `${category.slice(0, 3).toUpperCase()}-${String(i + 1).padStart(3, "0")}`,
        name,
        category,
        unit_price: price,
        unit_cost: money(price * (1 - margin)),
      });
    });
  }

  const customerCount = 160;
  const names = new Set<string>();
  const seen: Record<Segment, number> = { Enterprise: 0, SMB: 0, Consumer: 0 };
  const customers = Array.from({ length: customerCount }, (_, i) => {
    const position = (i + 0.5) / customerCount;
    const segment: Segment =
      position < SEGMENTS.Enterprise.share
        ? "Enterprise"
        : position < SEGMENTS.Enterprise.share + SEGMENTS.SMB.share
          ? "SMB"
          : "Consumer";
    let name = "";
    do {
      name = segment === "Consumer" ? `${pick(FIRST)} ${pick(LAST)}` : `${pick(COMPANY_A)} ${pick(COMPANY_B)}`;
    } while (names.has(name));
    names.add(name);

    // Most customers predate the 12-month window; the rest join during it.
    const signup =
      random() < 0.65 ? DATA_START - between(15, 500) * DAY : DATA_START + between(0, 300) * DAY;
    // Every Nth customer of a segment churns, which fixes each segment's churn rate.
    const every = Math.round(1 / SEGMENTS[segment].churn);
    const churned = ++seen[segment] % every === 0;
    const churnedAt = churned ? Math.max(signup + 45 * DAY, DATA_START + between(60, 300) * DAY) : Infinity;
    return {
      id: i + 1,
      name,
      email: `${name.toLowerCase().replace(/[^a-z]+/g, ".")}@example.com`,
      segment,
      region_id: weighted(regions, (r) => REGION_WEIGHTS[r.id - 1]).id,
      signup_date: signup,
      churned,
      churnedAt,
    };
  });

  // Modest growth through the year, with a November peak.
  const monthWeights = [1.04, 0.82, 0.84, 0.92, 0.93, 0.97, 0.95, 0.99, 1.06, 1.12, 1.19, 1.5];
  const weightTotal = monthWeights.reduce((a, b) => a + b, 0);
  const dates: number[] = [];
  monthWeights.forEach((weight, month) => {
    const start = Date.UTC(2025, 11 + month, 1);
    const days = new Date(Date.UTC(2025, 12 + month, 0)).getUTCDate();
    const count = Math.round((weight / weightTotal) * ORDER_COUNT);
    for (let i = 0; i < count; i++) dates.push(start + between(0, days - 1) * DAY);
  });
  dates.sort((a, b) => a - b);

  const orders: { id: number; customer_id: number; order_date: string; status: string; total_amount: number }[] = [];
  const items: { id: number; order_id: number; product_id: number; quantity: number; unit_price: number; discount_pct: number }[] = [];

  for (const date of dates) {
    const eligible = customers.filter((c) => c.signup_date <= date && date <= c.churnedAt);
    const customer = weighted(eligible, (c) => SEGMENTS[c.segment].orderWeight);
    const profile = SEGMENTS[customer.segment];
    const orderId = orders.length + 1;

    const lines = weighted([1, 2, 3, 4, 5], (n) => [0.22, 0.34, 0.26, 0.12, 0.06][n - 1]);
    const chosen = new Set<number>();
    let refundOdds = 0; // driven by the riskiest category in the basket
    while (chosen.size < lines) {
      const product = weighted(products, (p) => {
        const expensive = p.unit_price > 600;
        if (customer.segment === "Consumer") return expensive ? 0.08 : p.category === "Accessories" ? 3 : 1;
        return customer.segment === "Enterprise" && expensive ? 1.4 : 1;
      });
      if (chosen.has(product.id)) continue;
      chosen.add(product.id);
      refundOdds = Math.max(refundOdds, CATALOG[product.category].refund);
      items.push({
        id: items.length + 1,
        order_id: orderId,
        product_id: product.id,
        quantity: between(...profile.quantity),
        unit_price: product.unit_price,
        discount_pct: pick(profile.discounts),
      });
    }

    const recent = date > DATA_END - 14 * DAY;
    const status =
      recent && random() < 0.4 ? "pending" : random() < refundOdds ? "refunded" : "completed";
    orders.push({ id: orderId, customer_id: customer.id, order_date: isoDate(date), status, total_amount: 0 });
  }

  return {
    regions,
    customers: customers.map((customer) => ({
      id: customer.id,
      name: customer.name,
      email: customer.email,
      segment: customer.segment,
      region_id: customer.region_id,
      signup_date: isoDate(customer.signup_date),
      churned: customer.churned,
    })),
    products,
    orders,
    order_items: items,
  };
}

const SCHEMA = `
DROP TABLE IF EXISTS order_items, orders, customers, products, regions;

CREATE TABLE regions (
  id       integer PRIMARY KEY,
  name     text NOT NULL UNIQUE,
  country  text NOT NULL,
  tax_rate numeric(5,2) NOT NULL CHECK (tax_rate >= 0)
);
CREATE TABLE customers (
  id          integer PRIMARY KEY,
  name        text NOT NULL,
  email       text NOT NULL UNIQUE,
  segment     text NOT NULL CHECK (segment IN ('Enterprise', 'SMB', 'Consumer')),
  region_id   integer NOT NULL REFERENCES regions (id),
  signup_date date NOT NULL,
  churned     boolean NOT NULL DEFAULT false
);
CREATE TABLE products (
  id         integer PRIMARY KEY,
  sku        text NOT NULL UNIQUE,
  name       text NOT NULL,
  category   text NOT NULL,
  unit_price numeric(12,2) NOT NULL CHECK (unit_price > 0),
  unit_cost  numeric(12,2) NOT NULL CHECK (unit_cost >= 0)
);
CREATE TABLE orders (
  id           integer PRIMARY KEY,
  customer_id  integer NOT NULL REFERENCES customers (id),
  order_date   date NOT NULL,
  status       text NOT NULL CHECK (status IN ('completed', 'refunded', 'pending')),
  total_amount numeric(12,2) NOT NULL DEFAULT 0
);
CREATE TABLE order_items (
  id           integer PRIMARY KEY,
  order_id     integer NOT NULL REFERENCES orders (id),
  product_id   integer NOT NULL REFERENCES products (id),
  quantity     integer NOT NULL CHECK (quantity > 0),
  unit_price   numeric(12,2) NOT NULL CHECK (unit_price > 0),
  discount_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100)
);

CREATE INDEX orders_order_date_idx ON orders (order_date);
CREATE INDEX orders_customer_id_idx ON orders (customer_id);
CREATE INDEX order_items_order_id_idx ON order_items (order_id);
CREATE INDEX order_items_product_id_idx ON order_items (product_id);
CREATE INDEX products_category_idx ON products (category);
CREATE INDEX customers_region_id_idx ON customers (region_id);
`;

async function rebuild(pool: Pool) {
  const data = generate();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(SCHEMA);
    for (const table of TABLES) {
      await client.query(`INSERT INTO ${table} SELECT * FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb)`, [
        JSON.stringify(data[table]),
      ]);
    }
    // Order totals are derived from the line items, so the two always agree.
    await client.query(`
      UPDATE orders SET total_amount = lines.total
      FROM (
        SELECT order_id, ROUND(SUM(quantity * unit_price * (1 - discount_pct / 100)), 2) AS total
        FROM order_items GROUP BY order_id
      ) AS lines
      WHERE lines.order_id = orders.id`);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  for (const table of TABLES) console.log(`  ${table.padEnd(12)} ${data[table].length} rows`);
}

async function canRead(url: string) {
  const pool = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 10_000 });
  pool.on("error", () => {});
  try {
    await pool.query("SELECT 1 FROM orders LIMIT 1");
    return true;
  } catch {
    return false;
  } finally {
    await pool.end().catch(() => {});
  }
}

async function grantReader(pool: Pool) {
  const { rows } = await pool.query("SELECT current_database() AS db");
  await pool.query(`GRANT CONNECT ON DATABASE "${rows[0].db}" TO ${READER_ROLE}`);
  await pool.query(`GRANT USAGE ON SCHEMA public TO ${READER_ROLE}`);
  await pool.query(`GRANT SELECT ON ${TABLES.join(", ")} TO ${READER_ROLE}`);
  await pool.query(`ALTER ROLE ${READER_ROLE} SET default_transaction_read_only = on`);
  await pool.query(`ALTER ROLE ${READER_ROLE} SET statement_timeout = '5s'`);
}

function saveReaderUrl(url: string) {
  const current = existsSync(".env.local") ? readFileSync(".env.local", "utf8") : "";
  const line = `DATABASE_URL_READONLY="${url}"`;
  if (/^DATABASE_URL_READONLY=.*$/m.test(current)) {
    writeFileSync(".env.local", current.replace(/^DATABASE_URL_READONLY=.*$/m, () => line));
  } else {
    appendFileSync(".env.local", `${current.endsWith("\n") || !current ? "" : "\n"}${line}\n`);
  }
}

/** Creates the read-only role. If the host refuses, the app falls back to DATABASE_URL. */
async function ensureReader(pool: Pool) {
  try {
    const exists = (await pool.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [READER_ROLE])).rowCount;
    const saved = process.env.DATABASE_URL_READONLY;
    if (exists && saved) {
      await grantReader(pool);
      if (await canRead(saved)) return console.log(`  ${READER_ROLE}: existing role re-granted`);
    }

    const password = `${randomBytes(24).toString("base64url")}-aZ9`;
    await pool.query(`${exists ? "ALTER" : "CREATE"} ROLE ${READER_ROLE} LOGIN PASSWORD '${password}'`);
    await grantReader(pool);

    const url = new URL(ADMIN_URL!);
    url.username = READER_ROLE;
    url.password = password;
    let ok = false;
    for (let attempt = 0; attempt < 5 && !ok; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 3000));
      ok = await canRead(url.toString());
    }
    if (!ok) throw new Error("the new role could not log in");
    saveReaderUrl(url.toString());
    process.env.DATABASE_URL_READONLY = url.toString();
    console.log(`  ${READER_ROLE}: ready, connection saved to .env.local`);
  } catch (error) {
    console.warn(`  Read-only role unavailable (${(error as Error).message}).`);
    console.warn("  The app will use DATABASE_URL inside read-only transactions.");
  }
}

async function captureSnapshot() {
  const { runReadOnly } = await import("../lib/db");
  const { STARTERS } = await import("../lib/demoCache");
  const { validateSql } = await import("../lib/guardrails");
  const snapshot: Record<string, unknown> = {};
  for (const starter of STARTERS) {
    const check = validateSql(starter.sql);
    if (!check.ok) throw new Error(`Starter ${starter.id} fails the guardrails: ${check.reason}`);
    const { columns, rows } = await runReadOnly(check.sql);
    snapshot[starter.id] = { capturedAt: new Date().toISOString().slice(0, 10), columns, rows };
    console.log(`  ${starter.id.padEnd(22)} ${rows.length} rows`);
  }
  writeFileSync("lib/demoSnapshot.json", `${JSON.stringify(snapshot, null, 2)}\n`);
}

async function main() {
  if (!ADMIN_URL) throw new Error("DATABASE_URL is not set (see .env.example)");
  const pool = new Pool({ connectionString: ADMIN_URL, max: 1 });
  try {
    console.log("Tables");
    await rebuild(pool);
    console.log("Access");
    await ensureReader(pool);
  } finally {
    await pool.end();
  }
  console.log("Starter snapshot");
  await captureSnapshot();
}

main().catch((error) => {
  console.error("Seed failed:", error.message);
  process.exit(1);
});
