# Brief 29e: four more fixes from screenshots (real ledger, 1440×900)

## 1. Usage page: "Per agent" panel is empty
- On the real ledger, the panel shows only its title, while the KPIs above it show 1.6M tokens, $0.0554, 17 fixer attempts, and the reporter has a `report_summary` event.
- Find why the per-agent rows are empty (data, filter, or rendering) and fix it. It must list at least the fixer (model gpt-6-luna, 17 calls in live runs) and the reporter.
- Add a test with a seeded ledger that has `model_usage` events from a night run and a `report_summary`, asserting the rendered rows.

## 2. Run page still lists 53 "not tried" items for `night-2026-12-18`
- The items panel lists bench copies (`…-after-trial1-with` / `-without`) with a "not tried" chip. 29d's own note says the run view still lists items whose `items.run_id` is that run but that no run worked. That is the cause here.
- **Fix:** the run page's items panel lists only items with an attempt worked in that run.
  - Bench copies (`bench_of` not null) never appear on a run page unless that run worked them.
  - Live items the run scouted but never worked go into a separate collapsed panel, "Scouted, not tried (n)".
  - The header counts and the "Items (n)" title count worked items only. For this night that is 17.
- Test: a night whose `items.run_id` owns bench copies it never worked shows 0 of them in the items panel.

## 3. Overview: "Fixes kept" shows only one row
- The fit-to-viewport layout squeezes the kept-fixes table to a single visible row at 1440×900.
- **Fix:** the Overview page uses normal page scrolling (it has too much content to fit one screen), and its long lists keep their own inner scroll:
  - Fixes kept: min-height 360px, max-height 520px;
  - the middle row's panels: min-height 220px.
  - The Experiments panel shows its headline, interval bar with labels, the "15 of 32" line and the memory line with no inner scroll at 1440px width.
  - Keep fit-to-viewport only where a page has one main list: Runs, Run, Touch points, Usage top spenders, Ask.

## 4. File names are cut off
- In Most touched files (Overview, Touch points) and the file columns of item tables, paths show as "src/languages/vbnet…".
- **Fix:** show the file's base name in the text colour, with its directory in muted text before it, and truncate **the directory first**, at the start (`…/languages/vbnet.js`), never the base name. The full path goes in `title`.

## Scope
- `src/dashboard/*`, read helpers in `src/ledger/db.ts` if needed, and new tests.
- Don't edit existing tests: if one blocks a fix, stop and report. No NOSONAR. Keep duplication low.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.
