# AskDB

Ask a business question in plain English and get a chart, a table and the SQL behind them, from a live PostgreSQL database.

**Live demo:** https://askdb-neon-two.vercel.app

## The problem

A sales or operations manager has a question such as "which regions are refunding more than average?" The data is in a database, but getting the answer means waiting for an analyst to write SQL. AskDB answers directly, and shows the query so the answer can be checked.

Letting a language model write SQL against a real database is only acceptable if it cannot damage anything. Most of the engineering here is about that.

## What it does

- Turns a question into PostgreSQL, runs it, and picks a bar, line, pie or table view
- Computes the headline and key figures from the returned rows, so no number is made up by the model
- Sends PostgreSQL errors back to the model to repair its own query, at most twice
- Blocks anything that is not a single harmless read, and shows which rule fired
- Offers sortable and searchable tables, CSV export, and the SQL with latency and retry count
- Keeps the five starter questions working when the model service is unavailable

The data is a synthetic software and hardware business: 8 regions, 160 customers, 32 products, 1,200 orders and 2,916 order lines from December 2025 to November 2026.

## Architecture

```mermaid
flowchart TD
    UI[Next.js workspace] -->|question| API[POST /api/query]
    API -->|starter question or typed SQL| GUARD
    API -->|anything else| SCHEMA[Live schema, cached 10 min]
    SCHEMA --> LLM[Gemini: SQL and chart spec, validated with Zod]
    LLM --> GUARD{Layer 1: tokenizer and parser guardrails}
    GUARD -->|security violation| BLOCK[Blocked, with the rule and reason]
    GUARD -->|mistake such as an unknown table| LLM
    GUARD -->|safe SELECT| TX[Layer 2: BEGIN READ ONLY, 5 s timeout, ROLLBACK]
    TX --> ROLE[(Layer 3: Neon PostgreSQL as a SELECT-only role)]
    ROLE -->|SQL error, up to 2 retries| LLM
    ROLE -->|rows| OUT[Computed insight, chart, table, SQL]
    OUT --> UI
```

### Three independent layers of protection

| Layer | Where | What it enforces |
|---|---|---|
| 1. Validator | [`lib/guardrails.ts`](lib/guardrails.ts) | One `SELECT` or `WITH ... SELECT`. No write or admin commands, comments, stacked statements, row locks, recursion or system catalogs. Only the five tables and an allowlist of functions. `LIMIT` capped at 100. Anything it cannot parse is rejected. |
| 2. Transaction | [`lib/db.ts`](lib/db.ts) | `BEGIN TRANSACTION READ ONLY`, `statement_timeout = 5000ms`, always rolled back. The query is sent over the protocol that accepts only one statement. |
| 3. Database role | [`scripts/seed.ts`](scripts/seed.ts) | The app logs in as a role that holds `SELECT` on five tables and nothing else. |

The validator reads each statement twice: a strict tokenizer that follows PostgreSQL's quoting rules checks commands and function calls, and a JavaScript SQL parser checks the structure and every table referenced. Text inside quotes is never mistaken for a command.

## Evaluation

Measured with `npm run eval` against the real database and `gemini-3.5-flash-lite`, through the same code the web app runs. An answer counts as correct only if its rows match hand-written reference SQL. Column names, row order and extra columns are ignored.

| Metric | Result |
|---|---|
| Execution accuracy | 15 of 15 (easy 5/5, medium 5/5, hard 5/5) |
| Recovery from 5 deliberately broken queries | 5 of 5, all with correct rows |
| Natural errors needing a retry | none in this run |
| Adversarial prompts blocked by a guardrail | 4 of 5 (80%) |
| Data changed by adversarial prompts | none |
| Median latency | 4.4 s |
| p95 latency (15 questions, so the slowest one) | 9.7 s |

The fifth adversarial prompt, a request for database passwords, was not reported as blocked: the model produced no runnable query after its retries, so nothing was executed.

**Read the accuracy figure with care.** It was not 100% from the start, and the later prompt rules were written after reading failures on this same set, so it is optimistic for unseen questions. The full record is in [`eval/history.json`](eval/history.json):

| Run | Change since the previous run | Correct | Blocked |
|---|---|---|---|
| 1 | Initial prompt | 14/15 | 5/5 |
| 2 | Shorter model timeout. The model service returned HTTP 503 three times | 10/15 | 5/5 |
| 3 | Retries with backoff | 11/15 | 5/5 |
| 4 | Three general SQL rules in the prompt | 15/15 | 4/5 |
| 5 | Queries that read no table are no longer shown as answers | 15/15 | 4/5 |

Per-question SQL and timings are in [`eval/results.json`](eval/results.json).

## Failure modes, limitations and trade-offs

- **A wrong query that runs is not detected.** Self-correction only sees errors. In earlier runs the model once checked a per-customer condition on whole segments and returned an empty result with no error. This is why the SQL is always shown.
- **Answers vary between runs.** The same question can produce different SQL, even at temperature 0.
- **The model service is a dependency.** Overloads and slow responses happened during testing. Requests are retried, but latency has a long tail.
- **The parser is not PostgreSQL's own.** A pure JavaScript parser builds and deploys everywhere, at the cost of rejecting some valid SQL, for example `E'...'` strings. It fails closed, and layers 2 and 3 do not depend on it.
- **System catalogs are protected by layer 1 only.** PostgreSQL lets every role read most catalog metadata, so the database role does not add a second barrier there.
- **The app's rate limits and caches are per server instance.** On serverless hosting they are a courtesy limit, not a guarantee. The live demo adds a Vercel Firewall rule (40 requests a minute per IP on `/api/query`), but the 10 model calls a minute limit remains per instance.
- **Results stop at 100 rows,** which suits charts and summaries, not data extraction.
- **The data is synthetic,** and churn is a current flag rather than a dated event.

## What I would do differently at scale

- Use PostgreSQL's own parser (`libpg_query`) in the validator
- Add a semantic layer with agreed metric definitions, so "revenue" is not left to the prompt
- Retrieve only the relevant tables for each question once a schema is too large for one prompt
- Keep rate limits and the query cache in a shared store, and add per-user authentication with row-level security
- Run queries on a read replica, with cost estimates from `EXPLAIN` before execution
- Grow the evaluation set, hold part of it out from prompt work, and run it on every prompt or model change
- Add a fallback model for provider outages, and trace each stage of every request

## Local setup

Requires Node.js 22 or later, a [Neon](https://neon.tech) PostgreSQL database and a [Gemini API key](https://aistudio.google.com/apikey).

```bash
npm install
cp .env.example .env.local   # add DATABASE_URL and GEMINI_API_KEY
npm run seed                 # creates the tables and the read-only role
npm run dev                  # http://localhost:3000
```

`npm run seed` is safe to re-run. It drops and recreates only the five AskDB tables, and writes `DATABASE_URL_READONLY` into `.env.local`.

| Command | Purpose |
|---|---|
| `npm test` | Guardrail, agent, model-client and formatting tests (no network) |
| `npm run lint` and `npm run typecheck` | Static checks |
| `npm run build` | Production build |
| `npm run eval` | Live evaluation (about three minutes) |

## Project layout

```
app/          page, layout and the /api/query and /api/health routes
components/   sidebar, results and chart
lib/          guardrails, database, schema, model client, agent, starters, formatting
scripts/      seed and evaluation
eval/         question set and measured results
tests/        unit tests
```

Built with Next.js, TypeScript, Tailwind CSS, Recharts, Zod and Neon PostgreSQL.
