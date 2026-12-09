import { describe, expect, it } from "vitest";
import { looksLikeSql } from "@/lib/agent";
import { TABLES } from "@/lib/format";
import { validateSql } from "@/lib/guardrails";
import { previewQuery, previewedTable } from "@/lib/preview";

describe("table previews", () => {
  it.each(TABLES)("%s runs as typed SQL and passes the guardrails", (table) => {
    const sql = previewQuery(table);
    expect(looksLikeSql(sql)).toBe(true);
    expect(validateSql(sql)).toMatchObject({ ok: true });
    expect(previewedTable(sql)).toBe(table);
  });

  it("does not mistake other questions for a preview", () => {
    expect(previewedTable("Show me the latest orders")).toBeNull();
    expect(previewedTable("SELECT * FROM orders")).toBeNull();
  });
});
