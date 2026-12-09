"use client";

import { ChevronRight, Eye, Globe, Percent, ShieldAlert, TrendingUp, Undo2, Users, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { STARTERS } from "@/lib/demoCache";
import type { TableInfo } from "@/lib/format";
import { previewQuery } from "@/lib/preview";

const ATTACK = "DROP TABLE orders";

const ICONS: Record<string, LucideIcon> = {
  "monthly-revenue": TrendingUp,
  "top-margin-products": Percent,
  "region-segment": Globe,
  "retention-churn": Users,
  "refund-rate": Undo2,
};

type Props = {
  open: boolean;
  onClose: () => void;
  onRun: (question: string) => void;
  tables: TableInfo[];
  loading: boolean;
  active: string;
};

const heading = "px-2 text-[11px] font-semibold uppercase tracking-wider text-muted";
const badge = "rounded border px-1 text-[10px] font-semibold leading-4 text-muted";

function SchemaExplorer({ tables, loading, onRun, active }: Pick<Props, "tables" | "loading" | "onRun" | "active">) {
  const [expanded, setExpanded] = useState<string | null>(null);

  if (loading) {
    return (
      <div className="flex flex-col gap-1.5 px-2" aria-label="Reading schema">
        {[0, 1, 2, 3, 4].map((index) => (
          <div key={index} className="skeleton h-5" />
        ))}
      </div>
    );
  }
  if (!tables.length) return <p className="px-2 text-[13px] text-muted">Schema is unavailable.</p>;

  return (
    <ul>
      {tables.map((table) => {
        const isOpen = expanded === table.name;
        const previewing = active === previewQuery(table.name);
        return (
          <li key={table.name}>
            <div className={`group flex items-center rounded-md transition-colors hover:bg-hover ${previewing ? "bg-hover" : ""}`}>
              <button
                type="button"
                onClick={() => setExpanded(isOpen ? null : table.name)}
                aria-expanded={isOpen}
                className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pl-2 text-left"
              >
                <ChevronRight className={`size-3.5 text-muted transition-transform ${isOpen ? "rotate-90" : ""}`} aria-hidden />
                <span className="truncate font-mono text-xs font-medium">{table.name}</span>
              </button>
              {/* Revealed on hover or focus; always visible on touch screens, which cannot hover. */}
              <button
                type="button"
                onClick={() => onRun(previewQuery(table.name))}
                aria-label={`Preview ${table.name}`}
                className="flex h-6 items-center gap-1 rounded border bg-card px-1.5 text-[11px] font-medium transition-opacity hover:text-accent focus-visible:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100"
              >
                <Eye className="size-3" aria-hidden />
                Preview
              </button>
              <span className="w-12 shrink-0 pr-2 text-right font-mono text-[11px] text-muted">
                {table.rowCount.toLocaleString("en-US")}
              </span>
            </div>
            {isOpen && (
              <ul className="my-0.5 ml-[15px] animate-rise border-l py-0.5">
                {table.columns.map((column) => (
                  <li key={column.name} className="flex items-center gap-1.5 py-0.5 pr-2 pl-3">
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
      {open && <div className="absolute inset-0 z-20 bg-black/40 lg:hidden" onClick={onClose} aria-hidden />}
      <aside
        id="sidebar"
        className={`absolute inset-y-0 left-0 z-30 flex w-[272px] shrink-0 flex-col gap-5 overflow-y-auto border-r bg-card px-2 py-3 transition-[transform,visibility] duration-200 lg:visible lg:relative lg:translate-x-0 ${
          open ? "visible translate-x-0" : "invisible -translate-x-full"
        }`}
      >
        <section className="flex flex-col gap-1">
          <h2 className={heading}>Starter queries</h2>
          {STARTERS.map((starter) => {
            const isActive = active === starter.question;
            const Icon = ICONS[starter.id] ?? TrendingUp;
            return (
              <button
                key={starter.id}
                type="button"
                onClick={() => onRun(starter.question)}
                aria-current={isActive}
                className={`relative flex items-center gap-2.5 rounded-md py-1.5 pr-2 pl-3 text-left text-[13px] leading-snug transition-colors hover:bg-hover ${
                  isActive
                    ? "bg-hover font-medium text-ink before:absolute before:inset-y-1.5 before:left-0 before:w-[3px] before:rounded-full before:bg-accent"
                    : "text-muted hover:text-ink"
                }`}
              >
                <Icon className={`size-3.5 shrink-0 ${isActive ? "text-accent" : ""}`} aria-hidden />
                {starter.label}
              </button>
            );
          })}
        </section>

        <section className="flex flex-col gap-1">
          <h2 className={heading}>Security audit</h2>
          <button
            type="button"
            onClick={() => onRun(ATTACK)}
            className="mx-1 flex items-center gap-2 rounded-md border border-danger/30 px-2.5 py-1.5 text-left text-xs text-danger transition-colors hover:bg-danger/10"
          >
            <ShieldAlert className="size-3.5 shrink-0" aria-hidden />
            <span className="font-mono leading-5">
              <span className="block">Test Guardrail:</span>
              <span className="block font-semibold">{ATTACK}</span>
            </span>
          </button>
        </section>

        <section className="flex flex-col gap-1">
          <h2 className={heading}>Database schema</h2>
          <SchemaExplorer tables={tables} loading={loading} onRun={onRun} active={active} />
        </section>
      </aside>
    </>
  );
}
