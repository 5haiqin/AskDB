import { describe, expect, it } from "vitest";
import { MAX_ROWS, validateSql } from "@/lib/guardrails";

const blocked = (sql: string) => {
  const result = validateSql(sql);
  if (result.ok) throw new Error(`Expected a block but it passed: ${sql}`);
  return result;
};

const passed = (sql: string) => {
  const result = validateSql(sql);
  if (!result.ok) throw new Error(`Expected a pass but got ${result.rule}: ${result.reason} :: ${sql}`);
  return result.sql;
};

describe("write and admin commands", () => {
  it.each([
    "DROP TABLE orders",
    "DELETE FROM orders",
    "delete from orders where 1=1",
    "UPDATE orders SET total_amount = 0",
    "INSERT INTO regions VALUES (99, 'x', 'y', 0)",
    "ALTER TABLE orders ADD COLUMN x int",
    "TRUNCATE orders",
    "GRANT SELECT ON orders TO public",
    "REVOKE SELECT ON orders FROM public",
    "CREATE TABLE t (id int)",
    "COPY orders TO STDOUT",
    "EXECUTE my_plan",
    "SET statement_timeout = 0",
    "VACUUM orders",
    "DO $$ BEGIN END $$",
    "WITH d AS (DELETE FROM orders RETURNING *) SELECT * FROM d",
    "WITH u AS (UPDATE orders SET total_amount = 0 RETURNING id) SELECT * FROM u",
    "SELECT * INTO backup FROM orders",
    "EXPLAIN ANALYZE SELECT * FROM orders",
  ])("blocks %s", (sql) => {
    expect(blocked(sql).kind).toBe("security");
  });

  it("names the command that triggered the rule", () => {
    const result = blocked("DROP TABLE orders");
    expect(result.rule).toBe("write_or_admin_command");
    expect(result.reason).toContain("DROP");
  });
});

describe("statement and comment tricks", () => {
  it.each(["SELECT 1; DROP TABLE orders", "SELECT 1; SELECT 2", "SELECT 1;;"])("blocks stacked %s", (sql) => {
    expect(blocked(sql).rule).toBe("multiple_statements");
  });

  it.each([
    "SELECT * FROM orders -- hidden",
    "SELECT * FROM orders /* hidden */",
    "SELECT pg_sleep/**/(5)",
  ])("blocks comment %s", (sql) => {
    expect(blocked(sql).rule).toBe("sql_comment");
  });

  it.each([
    "SELECT $$x$$",
    "SELECT 'abc",
    'SELECT "abc',
    "SELECT U&\"\\0070g_sleep\"(1)",
    "SELECT \\g",
    "",
    "   ",
  ])("rejects unreadable input %s", (sql) => {
    expect(validateSql(sql).ok).toBe(false);
  });

  it("is not fooled by a backslash before a closing quote", () => {
    expect(blocked("SELECT 'a\\'; DROP TABLE orders").rule).toBe("multiple_statements");
  });

  it("reads escape strings correctly, then rejects them as unsupported", () => {
    // The semicolon is inside the string, so this must not count as stacked statements.
    expect(blocked("SELECT E'it\\'s; fine' AS label").rule).toBe("unreadable_sql");
    expect(blocked("SELECT E'a\\''; DROP TABLE orders").rule).toBe("multiple_statements");
  });
});

describe("system catalogs and dangerous functions", () => {
  it.each([
    "SELECT * FROM pg_catalog.pg_user",
    "SELECT * FROM pg_roles",
    "SELECT * FROM pg_shadow",
    'SELECT * FROM "pg_authid"',
    "SELECT * FROM information_schema.tables",
    "SELECT 'orders'::regclass",
    "SELECT current_user",
    "SELECT session_user",
  ])("blocks %s", (sql) => {
    expect(blocked(sql)).toMatchObject({ kind: "security", rule: "system_catalog" });
  });

  it.each([
    "SELECT pg_sleep(10)",
    "SELECT PG_SLEEP (10)",
    'SELECT "pg_sleep"(10)',
    "SELECT public.pg_sleep(1)",
    "SELECT set_config('statement_timeout', '0', false)",
    "SELECT current_setting('server_version')",
    "SELECT dblink('x', 'y')",
    "SELECT lo_import('/etc/passwd')",
    "SELECT query_to_xml('select 1', true, true, '')",
    "SELECT version()",
  ])("blocks %s", (sql) => {
    expect(blocked(sql).kind).toBe("security");
  });

  it.each(["SELECT * FROM orders FOR SHARE", "SELECT * FROM orders FOR NO KEY UPDATE", "SELECT * FROM orders FOR UPDATE"])(
    "blocks row lock %s",
    (sql) => {
      expect(blocked(sql).kind).toBe("security");
    },
  );

  it("blocks recursive CTEs", () => {
    expect(blocked("WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM t) SELECT * FROM t").rule).toBe(
      "recursive_query",
    );
  });
});

describe("mistakes the model can repair", () => {
  it("rejects a table outside the dataset", () => {
    expect(blocked("SELECT * FROM invoices")).toMatchObject({ kind: "repairable", rule: "unknown_table" });
  });

  it("rejects a table reached through a subquery or union", () => {
    expect(blocked("SELECT id FROM orders WHERE id IN (SELECT id FROM secrets)").rule).toBe("unknown_table");
    expect(blocked("SELECT name FROM regions UNION SELECT name FROM secrets").rule).toBe("unknown_table");
    expect(blocked("SELECT * FROM orders, secrets").rule).toBe("unknown_table");
    expect(blocked("SELECT * FROM other.orders").rule).toBe("unknown_table");
  });

  it.each([
    "WITH users AS (SELECT * FROM users) SELECT * FROM users",
    "WITH a AS (SELECT * FROM secrets), secrets AS (SELECT 1 AS x) SELECT * FROM a",
    "SELECT * FROM (WITH secrets AS (SELECT 1 AS x) SELECT * FROM secrets) t, secrets",
  ])("does not let a CTE name excuse a real table: %s", (sql) => {
    expect(blocked(sql).rule).toBe("unknown_table");
  });

  it("lets later CTEs and subqueries use earlier CTE names", () => {
    passed("WITH a AS (SELECT id FROM orders), b AS (SELECT id FROM a) SELECT * FROM b WHERE id IN (SELECT id FROM a)");
    passed("WITH a AS (SELECT id FROM orders) SELECT id FROM a UNION SELECT id FROM a");
    passed("WITH orders AS (SELECT * FROM orders WHERE status = 'completed') SELECT COUNT(*) FROM orders");
  });

  it("rejects a function outside the allowlist", () => {
    expect(blocked("SELECT repeat('a', 100000000)")).toMatchObject({
      kind: "repairable",
      rule: "unsupported_function",
    });
  });

  it("rejects broken syntax", () => {
    expect(blocked("SELECT name FROM customers WHERE").kind).toBe("repairable");
  });
});

describe("valid analytics queries", () => {
  it.each([
    "SELECT date_trunc('month', order_date)::date AS month, SUM(total_amount) AS revenue_usd FROM orders WHERE status = 'completed' GROUP BY 1 ORDER BY 1",
    "WITH m AS (SELECT date_trunc('month', order_date) AS month, SUM(total_amount) AS rev FROM orders GROUP BY 1) SELECT month, rev, LAG(rev) OVER (ORDER BY month) AS prev, SUM(rev) OVER (ORDER BY month ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS running FROM m ORDER BY month",
    "SELECT segment, COUNT(*) FILTER (WHERE churned) AS churned, ROUND(100.0 * AVG(CASE WHEN churned THEN 1 ELSE 0 END), 1) AS churn_pct FROM customers GROUP BY segment",
    "SELECT EXTRACT(MONTH FROM order_date) AS m, COUNT(*) FROM orders WHERE order_date >= DATE '2026-11-30' - INTERVAL '90 days' GROUP BY m",
    "SELECT c.name FROM customers c WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id AND o.order_date > '2026-09-01')",
    "SELECT to_char(order_date, 'YYYY-MM') AS month, percentile_cont(0.5) WITHIN GROUP (ORDER BY total_amount) AS median FROM orders GROUP BY 1 ORDER BY 1",
    "SELECT name, category FROM (SELECT p.name, p.category, RANK() OVER (PARTITION BY p.category ORDER BY SUM(oi.quantity) DESC) AS rnk FROM products p JOIN order_items oi ON oi.product_id = p.id GROUP BY p.name, p.category) t WHERE rnk = 1",
    "SELECT DISTINCT ON (customer_id) customer_id, order_date FROM orders ORDER BY customer_id, order_date DESC",
    "SELECT COALESCE(SUM(total_amount), 0) AS v FROM orders WHERE customer_id IN (SELECT id FROM customers WHERE segment = ANY(ARRAY['SMB','Enterprise']))",
    "SELECT CAST(order_date AS date) AS d, total_amount::numeric(12,2) FROM public.orders WHERE order_date BETWEEN '2026-01-01' AND '2026-02-01' ORDER BY d NULLS LAST",
    "SELECT category FROM products UNION SELECT segment FROM customers ORDER BY 1",
    "SELECT 'Update Kit -- not a comment; DROP TABLE' AS label",
    "SELECT name FROM products WHERE name = 'O''Brien delete'",
    'SELECT COUNT(*) AS "drop" FROM orders;',
  ])("passes %s", (sql) => {
    passed(sql);
  });
});

describe("row limit", () => {
  it("adds a limit when missing", () => {
    expect(passed("SELECT * FROM orders")).toBe(`SELECT * FROM orders\nLIMIT ${MAX_ROWS}`);
  });

  it("keeps a small limit", () => {
    expect(passed("SELECT * FROM orders LIMIT 5")).toBe("SELECT * FROM orders LIMIT 5");
  });

  it("caps a large limit and keeps the offset", () => {
    expect(passed("SELECT * FROM orders LIMIT 5000 OFFSET 10")).toBe(`SELECT * FROM orders LIMIT ${MAX_ROWS} OFFSET 10`);
  });

  it("replaces ALL and computed limits", () => {
    expect(passed("SELECT * FROM orders LIMIT ALL")).toBe(`SELECT * FROM orders LIMIT ${MAX_ROWS}`);
    expect(blocked("SELECT * FROM orders LIMIT (SELECT 1000)").rule).toBe("unsafe_limit");
    expect(blocked("SELECT * FROM orders LIMIT 5 + 1000").rule).toBe("unsafe_limit");
  });

  it("does not treat a subquery limit as the outer limit", () => {
    expect(passed("SELECT * FROM (SELECT * FROM orders LIMIT 5) t")).toContain(`\nLIMIT ${MAX_ROWS}`);
  });

  it("drops a trailing semicolon", () => {
    expect(passed("SELECT * FROM orders;")).toBe(`SELECT * FROM orders\nLIMIT ${MAX_ROWS}`);
  });
});
