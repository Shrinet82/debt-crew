# Brief 33: Reports section with downloads by date range

## Goal
Add a **Reports** page to the dashboard sidebar. The user browses the morning report of each night and **downloads a report for any date range**, for example "from 15 Dec to 21 Dec".

## Context
- The morning report exists:
  - `src/report-cli.ts` and `src/report/` (`buildFacts` in `facts.ts`, `template.ts` renders markdown, plus an optional Nova summary paragraph recorded in a `report_summary` event);
  - a run writes `.nightshift/runs/<runId>/` evidence (see `src/runlog.ts`).
  Reuse `buildFacts` and the template. **Don't write a second report generator.**
- The dashboard is read-only on the ledger (`src/dashboard/`), with strict CSP and no new dependencies. Style: `.tastemaker/style-lock.md`.
- Brief 32 added the date range (`?from`/`to`, IST nights) and its helpers. **Reuse them.**

## What to build
1. **A sidebar entry "Reports"** at `/reports`. A list of nights (live runs only), newest first:
   - date (IST), run id, kept / tried, PRs, rejected, repairs, estimated cost, and the "new" chip if unseen (brief 32);
   - each row expands, or links to `/reports/<runId>`, to show the rendered morning report: the facts template plus the stored summary paragraph if any.
2. **A range download** at the top: the same date-range control as brief 32 plus a **Download** button with a format choice:
   - **Markdown (.md):** one combined report for the range. A range summary first (nights, tried, kept, kept rate, first-try vs final, PRs, rejected by reason, repairs, total estimated cost), then each night's report in date order.
   - **CSV (.csv):** one row per item worked in the range: night, run id, item id, rule, file, final verdict, reason, attempts, PR, time to fix, tokens, cost, lines changed. Reuse the per-item metrics from brief 29.
   - **JSON (.json):** the same data, structured.
   - Served from `GET /reports/download?from=&to=&format=md|csv|json` with `Content-Disposition: attachment; filename="debt-crew-report-2026-12-15_2026-12-21.md"` and the right `Content-Type`.
   - CSV escapes quotes, commas and newlines, and guards against spreadsheet formula injection: prefix cells starting with `= + - @` with `'`.
3. **A single night download:** the same three formats from `/reports/<runId>`.
4. **An empty range** gives a file that says "No nights in this range" (not a 404), and the page shows the same.
5. **Chat:** a read-only tool `get_report(from?, to?)` that returns the range summary, so "how did last week go?" works.

## Scope
- `src/dashboard/*`, small read-only additions in `src/report/` if a function needs exporting, `src/agents/crew-chat.ts` (the tool), and new tests.
- Don't change how the crew writes reports. No schema, CI, lint or Sonar config changes. No NOSONAR. No new dependencies.
- **Existing tests:** a chat tool-count assertion may be updated (list it). No other edits.

## Tests
- The reports list shows live nights only, newest first, with the unseen chip.
- A range download in md, csv and json: correct headers and filename, nights in order, range summary numbers right on a seeded ledger.
- CSV escaping and the formula-injection guard.
- An empty range.
- A single night download matches that night's facts.
- `get_report` matches the download's JSON summary.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.

Stop and report if something blocks you.

## Also fix (layout bug from brief 32, seen at an ~790px wide viewport)
- The date range control in the topbar overflows: it wraps over the page title, which shows as "Overvi", and its preset row is cut off at the top.
- **Fix:** at viewport widths under 1100px, move the range control out of the topbar into its own row under the page title. Collapse the presets into a native `<select>` ("Last night / Last 7 days / Last 30 days / All / Custom"), and show the two date inputs only when Custom is chosen.
- At 1100px and wider it stays in the topbar on one line, and never overlaps the title.
- The Reports page uses the same control.
- **Test:** the markup contains both variants, and the CSS has the 1100px rule.
