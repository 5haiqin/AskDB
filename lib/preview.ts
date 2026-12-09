/** Sample rows for the schema explorer. The query runs as typed SQL, so no model call is made. */
import { TABLES } from "@/lib/format";

export const previewQuery = (table: string) => `SELECT * FROM ${table} ORDER BY id DESC LIMIT 10`;

export const previewedTable = (question: string) =>
  TABLES.find((table) => previewQuery(table) === question) ?? null;
