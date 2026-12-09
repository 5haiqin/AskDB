"use client";

import { ArrowUpRight, CornerDownLeft, Menu, Moon, Sun } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Results, Stages } from "@/components/Results";
import { Sidebar } from "@/components/Sidebar";
import { STARTERS } from "@/lib/demoCache";
import type { HealthResponse, QueryResponse, Stage } from "@/lib/format";

const REPOSITORY = "https://github.com/5haiqin/AskDB";
const HISTORY_KEY = "askdb-history";
const HISTORY_SIZE = 6;

const failure = (status: "error" | "rate_limited", message: string): QueryResponse => ({
  status,
  message,
  meta: {
    latencyMs: 0,
    retries: 0,
    rowCount: 0,
    cached: false,
    modelUsed: null,
    readOnlyVerified: false,
    source: "none",
  },
});

/** Reads the NDJSON stream of stages, ending with the result. */
async function ask(question: string, signal: AbortSignal, onStage: (stage: Stage) => void): Promise<QueryResponse> {
  const response = await fetch("/api/query", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/x-ndjson" },
    body: JSON.stringify({ question }),
    signal,
  });
  // The Vercel firewall answers with its own body, not this API's response shape.
  if (response.status === 429) return failure("rate_limited", "Too many requests. Wait a minute and try again.");
  if (!response.headers.get("content-type")?.includes("ndjson") || !response.body) {
    return (await response.json()) as QueryResponse;
  }

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    buffer += value ?? "";
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line) continue;
      const event = JSON.parse(line);
      if (event.type === "stage") onStage(event.stage);
      else return event.data;
    }
    if (done) throw new Error("The response ended early.");
  }
}

function toggleTheme() {
  const dark = document.documentElement.classList.toggle("dark");
  try {
    localStorage.setItem("askdb-theme", dark ? "dark" : "light");
  } catch {
    // Storage can be blocked; the theme still applies to this visit.
  }
}

function LogoMark() {
  return (
    <svg viewBox="0 0 32 32" className="size-[22px] shrink-0" aria-hidden>
      <rect width="32" height="32" rx="8" className="fill-ink" />
      <path d="M9 22V15M16 22V9M23 22v-10" className="stroke-card" strokeWidth="3" strokeLinecap="round" fill="none" />
    </svg>
  );
}

function ConnectionPill({ health }: { health: HealthResponse | null }) {
  const connected = health?.database.connected;
  return (
    <div
      className={`flex h-7 items-center gap-2 rounded-full border px-2.5 text-xs whitespace-nowrap ${connected ? "border-ok/40" : ""}`}
      role="status"
    >
      <span className={`size-1.5 rounded-full ${connected ? "bg-ok" : "bg-muted"}`} aria-hidden />
      <span className={connected ? "font-medium text-ok-ink" : "text-muted"}>
        {health === null ? "Connecting" : connected ? "Neon" : "Database unreachable"}
        {connected && <span className="hidden sm:inline"> PostgreSQL</span>}
      </span>
      {connected && (
        <span className="hidden font-mono text-muted sm:inline">
          {health.totalRows.toLocaleString("en-US")} rows · {health.database.latencyMs} ms
        </span>
      )}
    </div>
  );
}

export default function Workspace() {
  const [input, setInput] = useState("");
  const [asked, setAsked] = useState("");
  const [stage, setStage] = useState<Stage | null>(null);
  const [running, setRunning] = useState(true);
  const [response, setResponse] = useState<QueryResponse | null>(null);
  const [history, setHistory] = useState<string[]>([]);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);

  const run = useCallback(async (question: string, remember = true) => {
    const text = question.trim();
    if (!text) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;

    setAsked(text);
    setInput(text);
    setStage(null);
    setRunning(true);
    setDrawerOpen(false);

    if (remember) {
      setHistory((previous) => {
        const next = [text, ...previous.filter((item) => item !== text)].slice(0, HISTORY_SIZE);
        localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
        return next;
      });
    }

    let result: QueryResponse;
    try {
      result = await ask(text, controller.signal, setStage);
    } catch {
      if (controller.signal.aborted) return;
      result = failure("error", "The server could not be reached. Check your connection and try again.");
    }
    if (controller.signal.aborted) return;
    setResponse(result);
    setRunning(false);
  }, []);

  // First visit: show a live overview without waiting for input or calling the model.
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        const saved = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
        if (Array.isArray(saved)) setHistory(saved.filter((item) => typeof item === "string"));
      } catch {
        localStorage.removeItem(HISTORY_KEY);
      }
      void run(STARTERS[0].question, false);
      setInput("");
    }, 0);
    return () => clearTimeout(timer);
  }, [run]);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/health", { signal: controller.signal })
      .then((result) => result.json())
      .then(setHealth)
      .catch(() => {});
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
      if (event.key === "Escape") setDrawerOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <header className="flex h-[52px] shrink-0 items-center gap-2 border-b bg-card px-3 sm:gap-3 sm:px-4">
        <button
          type="button"
          className="button w-8 justify-center px-0 lg:hidden"
          onClick={() => setDrawerOpen((open) => !open)}
          aria-expanded={drawerOpen}
          aria-controls="sidebar"
          aria-label="Toggle sidebar"
        >
          <Menu className="size-4" aria-hidden />
        </button>
        <span className="flex items-center gap-2 text-[15px] font-semibold tracking-tight">
          <LogoMark />
          AskDB
        </span>
        <div className="ml-auto flex items-center gap-2 sm:gap-3">
          <ConnectionPill health={health} />
          <button type="button" className="button w-8 justify-center px-0" onClick={toggleTheme} aria-label="Toggle dark mode">
            <Moon className="size-4 dark:hidden" aria-hidden />
            <Sun className="hidden size-4 dark:block" aria-hidden />
          </button>
          <a
            href={REPOSITORY}
            target="_blank"
            rel="noreferrer"
            aria-label="GitHub repository"
            className="flex items-center gap-0.5 text-[13px] text-muted hover:text-ink"
          >
            <span className="hidden sm:inline">GitHub</span>
            <ArrowUpRight className="size-3.5" aria-hidden />
          </a>
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <Sidebar
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          onRun={run}
          tables={health?.tables ?? []}
          loading={health === null}
          active={asked}
        />

        {/* `relative` keeps screen-reader-only labels inside this pane instead of stretching the page. */}
        <main className="relative min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-3 p-3 sm:p-5">
            <h1 className="sr-only">AskDB analytics workspace</h1>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void run(input);
              }}
              className="card flex items-center gap-2 p-1.5 pl-4 transition-colors focus-within:border-accent"
            >
              <label htmlFor="question" className="sr-only">
                Ask a question about the data
              </label>
              <input
                id="question"
                ref={inputRef}
                value={input}
                onChange={(event) => setInput(event.target.value)}
                maxLength={500}
                autoComplete="off"
                placeholder="Ask about your sales data"
                className="h-9 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-muted"
              />
              <kbd className="hidden rounded border bg-panel px-1.5 font-mono text-[11px] text-muted md:inline">
                Ctrl/⌘ K
              </kbd>
              <button
                type="submit"
                disabled={!input.trim()}
                className="flex h-9 items-center gap-1.5 rounded-md bg-ink px-3.5 text-[13px] font-medium text-card transition-opacity hover:opacity-90 disabled:opacity-40"
              >
                Run
                <CornerDownLeft className="size-3.5" aria-hidden />
              </button>
            </form>

            {history.length > 0 && (
              <div className="flex items-center gap-2 overflow-x-auto pb-0.5" aria-label="Recent questions">
                <span className="shrink-0 text-xs text-muted">Recent</span>
                {history.map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => void run(item)}
                    title={item}
                    className="max-w-64 shrink-0 truncate rounded-full border bg-card px-2.5 py-0.5 text-xs transition-colors hover:bg-hover"
                  >
                    {item}
                  </button>
                ))}
              </div>
            )}

            <div aria-live="polite" aria-busy={running} className="flex flex-col gap-3">
              {running ? (
                <Stages current={stage} />
              ) : (
                response && <Results key={`${asked}-${response.meta.latencyMs}`} response={response} onRun={run} onRetry={() => void run(asked, false)} />
              )}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
