# Brief 26: live dashboard over the ledger

## Goal
Add `npm run dashboard`, a small read-only web server that shows what the crew is doing and has done. It reads the SQLite ledger live and binds to localhost only. People open it through an SSH tunnel.

## Context
- The ledger (`src/ledger/schema.sql`, with migrations in `src/ledger/db.ts`) is the only record.
  - Tables: `runs` (kind is night, chaos, test or demo; test runs are bench runs), `items`, `steps` (per item and attempt; JSON `result`), `outcomes` (verdict, reason_code, diff, pr_number, lines_changed, rule_key, file), `events` (ts, type, run_id, item_id, attempt, step, detail JSON), `lessons`, `fixer_state`.
  - An item can have several attempts. Attempt 2 and later are repair attempts (`src/crew/repair.ts`).
  - Attempt 0 rows are closeout.
  - **An item's final result is its last attempt.** First-try result is attempt 1.
  - Bench copies have `bench_of`, `bench_label` and `bench_arm` ("with", "without", "repair").
- Reuse the existing read functions; don't rewrite them:
  - `buildCheckpoint` and `listBenchLabels` in `src/bench/report.ts`: the with/without benchmarks.
  - `buildRepairReport` in `src/bench/repair-report.ts`: repair replay.
  - `readBenchKind` / `readBenchConfigDetail` in `src/bench/bench.ts`: tell the two kinds apart.
  - `buildFacts` in `src/report/facts.ts`: a night's facts.
- The ledger path is `<dataDir>/ledger.sqlite`, where `dataDir` comes from `dataDirOf` in `src/night.ts`.
- PR links need the target repo: `target.repo` in the config file (`--config`, default `debt-crew.config.json`).
  - Read just that field from the JSON.
  - **The dashboard must not need tokens or `.env`,** so don't call `loadConfig` if it requires them.
  - If there's no config, show PR numbers without links.
- A crew process may be writing to the ledger while the dashboard reads it. Open it **read-only** (better-sqlite3 `readonly: true, fileMustExist: true`) and never migrate or write.
  - `openLedger` migrates, so don't use it for this connection.
  - If the reused functions need a `Ledger`, wrap the read-only connection in the shape they need.

## What to build
1. **`src/dashboard/data.ts`**: pure query functions over the read-only connection, each with tests.
   - **Overview:**
     - live runs (kind night) and bench runs counted separately;
     - items tried, kept and rejected;
     - first-try kept rate, final kept rate (after repair), and how many items needed a repair;
     - fixes kept, with PR numbers;
     - rejection reasons with counts.
   - **Now:**
     - the run that is still going (no `ended_utc`, recent events);
     - its current item, attempt and step;
     - the last 50 events;
     - whether the crew looks alive (last event within `DOWN_AFTER_MS` from `src/report/facts.ts`).
   - **Runs:** each run's kind, start, end, tried, kept, rejected and repair count. Run detail lists its items with rule, file, attempts, final verdict and reason, and PR.
   - **Item:** the item's rule, file and issue keys, then per attempt:
     - each step's status, start, finish, duration, and a short summary of its result: failure reason, the build/test/lint output tails, `newSonarIssues`, gate status;
     - the attempt's diff from `outcomes`;
     - the lessons shown (memory step);
     - the item's events.
     Link `bench_of` copies to their original and back.
   - **Benchmarks:**
     - every label with its kind;
     - for with/without runs: kept rates per arm, b/c, p-values, verdict and interval;
     - for repair runs: replayed, repaired, rate and interval, split by source reason.
   - **Touch points:** which code the crew touched.
     - Per file and per directory: items tried, kept, rejected, total lines changed.
     - Per Sonar rule: tried, kept, rejected and kept rate.
     - Live runs only by default; add a filter to include bench runs.
2. **`src/dashboard/server.ts`**: a `node:http` server. **No new dependencies.**
   - HTML pages: `/`, `/runs`, `/runs/<id>`, `/items/<id>`, `/bench`, `/touch`.
   - A JSON API under `/api/...` returns the same data. A later brief will build an agent on that API, so keep it clean and documented in the module.
   - The overview and "now" panels refresh by polling the JSON API every 5 seconds with a small inline script.
   - Only GET and HEAD; other methods get 405. Unknown routes get 404.
   - **Escape all ledger text in HTML** (diffs and output contain code and `<`).
   - Headers:
     - a strict Content-Security-Policy (self only; allow your inline script and style via a nonce or a hash);
     - `X-Content-Type-Options: nosniff`;
     - `Referrer-Policy: no-referrer`.
   - No external assets, CDNs or web fonts.
3. **`src/cli/dashboard.ts`** and the `dashboard` script in `package.json`.
   - Flags: `--port` (default 8787), `--host` (default 127.0.0.1), `--config`.
   - **Refuse any host that isn't loopback** (127.0.0.1, ::1, localhost) with a clear message and `EXIT_CONFIG`.
   - Print the URL and the SSH tunnel hint: `ssh -L 8787:localhost:8787 <vm>`.
4. **Look and feel:** this will be on camera in the demo video.
   - Clean, readable, dense but calm. System font stack. Light and dark via `prefers-color-scheme`.
   - Small inline SVG bar charts, no library:
     - kept vs rejected per night;
     - rejection reasons;
     - first-try vs final kept rate;
     - top touched files.
   - Green for kept, red for rejected, amber for repaired. Tables with right-aligned numbers.
   - A top nav for the six pages. A "live" dot that is green when the crew looks alive, grey otherwise.

## Scope
- New files under `src/dashboard/`, `src/cli/dashboard.ts`, `package.json` (script only), and new tests.
- Small read-only helpers in existing modules are fine, if a reused function needs them.
- Do not change crew behavior, the schema, existing tests, CI, lint rules or the Sonar config. No NOSONAR.
- Keep duplication low: SonarQube Cloud fails the PR above 3% duplicated new lines. Share helpers instead of copying.

## Tests
- Data functions against a seeded ledger. Use the existing test helpers in `test/` and `test/fakes/` where they fit. Cover:
  - first-try vs final kept with a repair;
  - touch-point grouping;
  - the live/bench filter;
  - the "now" panel with and without a running run.
- Server tests on an ephemeral port:
  - each page and API route returns 200;
  - unknown route 404, POST 405;
  - HTML escaping of a diff containing `<script>`;
  - the security headers;
  - the server never writes the ledger file.
- CLI refuses `--host 0.0.0.0`.
- Coverage on new code: 80% or more.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass, with no existing test changed.

Stop and report if something blocks you. Do not work around a failing check.
