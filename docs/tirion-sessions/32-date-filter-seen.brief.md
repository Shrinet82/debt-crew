# Brief 32: date filter and "not seen yet" runs

## Goal
Let the user pick a date range across the dashboard. Show which runs they haven't opened yet, so after a few nights away they see what's new.

## Context
- Dashboard: `src/dashboard/` (server-rendered, strict CSP with nonce, read-only ledger connection, no new dependencies). Style: `.tastemaker/style-lock.md`.
- Runs have `started_utc` in `runs`, and their end comes from process events (see `data.ts`).
- The user is in IST (UTC+5:30). A night run starts around 23:30 IST and ends around 06:30 IST the next day.

## 1. Date range filter
- A compact range control in the topbar, shown on Overview, Runs, Touch points and Usage. Presets: **Last night**, **Last 7 days**, **Last 30 days**, **All**, and **Custom** (two native `<input type="date">`).
- The range lives in the URL (`?from=YYYY-MM-DD&to=YYYY-MM-DD`, IST dates, inclusive), so links keep it. The sidebar links carry the current range.
- **A run belongs to the night it started in, in IST.** "Last night" means the latest night run.
- Every data function those pages use takes an optional range and filters runs by start time. The JSON API accepts the same `from`/`to`.
- Show the active range as a chip ("18 Dec → 21 Dec"), with an × to clear it.
- An empty range shows: "No runs between 18 Dec and 19 Dec."

## 2. "Not seen yet"
- The dashboard keeps a small state file, `<dataDir>/dashboard-state.json` (mode 0600, written atomically through a temp file and rename). It never touches the ledger.
  - Shape: `{ "seenRuns": { "<runId>": "<iso time first opened>" }, "lastVisit": "<iso>" }`.
- **A run is seen once its run page (`/runs/<id>`) is opened.** Opening any page updates `lastVisit`.
- **Banner on Overview** when there are unseen finished live runs: "2 runs since your last visit: night 18 Dec, night 19 Dec. Review", with each run linked.
  - "Mark all as seen" is a small POST button. POST follows the same origin, content-type and Host checks as `/api/ask`.
- A small amber dot by **Runs** in the sidebar with the unseen count. Unseen rows on the Runs page get a "new" chip.
- Only live (night) runs count. Bench runs are never "unseen".
- Routes: `GET /api/seen` returns the unseen runs; `POST /api/seen` with `{ runIds: [...] }` or `{ all: true }`.
- The chat agent gets a read-only tool `get_unseen_runs` ("runs the user has not opened yet; use for 'what happened since I last looked'"), so the chat can answer that.

## Scope
- `src/dashboard/*`, `src/agents/crew-chat.ts` (the new tool), `prompts/crew-chat.md` (one line about the new tool), and new tests.
- No crew, schema, CI, lint or Sonar config changes. No NOSONAR. No new dependencies.
- **Existing tests:** a test that counts the chat tools may have its count updated (requirement change). List it. Change no other existing test.

## Tests
- Range parsing: presets, custom dates, an invalid `from > to` (gives 400 on the API; the page falls back to All with a note), and the IST night boundary (a run starting 2026-12-18 18:30 UTC belongs to 19 Dec IST).
- Pages and APIs filtered by the range.
- The state file: opening a run page marks it seen; the Overview banner lists unseen finished live runs only; POST mark-all works; bad Origin gets 403; the file mode is 0600; a corrupt file is treated as empty and rewritten.
- `get_unseen_runs` returns the same as `/api/seen`.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.

Stop and report if something blocks you.
