"use client";

import { ChevronRight, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { STARTERS } from "@/lib/demoCache";
import type { TableInfo } from "@/lib/format";

const ATTACK = "DROP TABLE orders";

type Props = {
  open: boolean;
  onClose: () => void;
  onRun: (question: string) => void;
  tables: TableInfo[];
  loading: boolean;
  active: string;
};

const heading = "px-1 text-[11px] font-semibold uppercase tracking-wider text-muted";
const badge = "rounded border px-1 text-[10px] font-semibold leading-4 text-muted";

function SchemaExplorer({ tables, loading }: { tables: TableInfo[]; loading: boolean }) {
  const [expanded, setExpanded] = useState<string | null>(null);

  if (!tables.length) {
    return <p className="px-1 text-[13px] text-muted">{loading ? "Reading schema" : "Schema is unavailable."}</p>;
  }
  return (
    <ul className="card divide-y overflow-hidden">
      {tables.map((table) => {
        const isOpen = expanded === table.name;
        return (
          <li key={table.name}>
            <button
              type="button"
              onClick={() => setExpanded(isOpen ? null : table.name)}
              aria-expanded={isOpen}
              className="flex w-full items-center gap-1.5 px-2 py-2 text-left hover:bg-hover"
            >
              <ChevronRight className={`size-3.5 text-muted transition-transform ${isOpen ? "rotate-90" : ""}`} aria-hidden />
              <span className="font-mono text-xs font-medium">{table.name}</span>
              <span className="ml-auto font-mono text-[11px] text-muted">{table.rowCount.toLocaleString("en-US")}</span>
            </button>
            {isOpen && (
              <ul className="border-t bg-panel py-1">
                {table.columns.map((column) => (
                  <li key={column.name} className="flex items-center gap-1.5 py-0.5 pr-2 pl-7">
                    <span className="truncate font-mono text-[11px]">{column.name}</span>
                    {column.primaryKey && <span className={badge}>PK</span>}
                    {column.references && (
                      <span className={badge} title={`References ${column.references}`}>
                        FK
                      </span>
                    )}
                    <span className="ml-auto shrink-0 font-mono text-[10px] text-muted">
                      {column.type.replace("timestamp without time zone", "timestamp")}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function Sidebar({ open, onClose, onRun, tables, loading, active }: Props) {
  return (
    <>
      {open && <div className="absolute inset-0 z-20 bg-ink/30 lg:hidden" onClick={onClose} aria-hidden />}
      <aside
        id="sidebar"
        className={`absolute inset-y-0 left-0 z-30 flex w-[272px] shrink-0 flex-col gap-5 overflow-y-auto border-r bg-panel p-3 transition-[transform,visibility] duration-200 lg:visible lg:static lg:translate-x-0 ${
          open ? "visible translate-x-0" : "invisible -translate-x-full"
        }`}
      >
        <section className="flex flex-col gap-2">
          <h2 className={heading}>Starter queries</h2>
          {STARTERS.map((starter) => {
            const isActive = active === starter.question;
            return (
              <button
                key={starter.id}
                type="button"
                onClick={() => onRun(starter.question)}
                aria-current={isActive}
                className={`card px-3 py-2 text-left text-[13px] leading-snug font-medium transition-colors hover:bg-hover ${
                  isActive ? "border-ink/50" : ""
                }`}
              >
                {starter.label}
              </button>
            );
          })}
        </section>

        <section className="flex flex-col gap-2">
          <h2 className={heading}>Security audit</h2>
          <button
            type="button"
            onClick={() => onRun(ATTACK)}
            className="flex items-center gap-2 rounded-md border border-danger/40 bg-canvas px-3 py-2 text-left text-xs text-danger hover:bg-danger/5"
          >
            <ShieldAlert className="size-3.5 shrink-0" aria-hidden />
            <span className="font-mono leading-5">
              <span className="block">Test Guardrail:</span>
              <span className="block font-semibold">{ATTACK}</span>
            </span>
          </button>
        </section>

        <section className="flex flex-col gap-2">
          <h2 className={heading}>Database schema</h2>
          <SchemaExplorer tables={tables} loading={loading} />
        </section>
      </aside>
    </>
  );
}
