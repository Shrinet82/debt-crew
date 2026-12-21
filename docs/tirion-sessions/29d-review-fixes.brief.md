# Brief 29d: three fixes from reviewing brief 29 at 1440×900

## Goal
Fix three problems seen in screenshots of the dashboard (real ledger, 1440×900 viewport). Keep `.tastemaker/style-lock.md` as it is.

## 1. A night's run page lists closeout-only items
- `/runs/night-2026-12-18` shows "Items (53)". Most rows are bench copies (ids like `…-after-trial1-with`) with a "notified" chip. They appear only because the night run's **closeout** (attempt 0: `closeout` and `human_decision` events) touched them.
- The night actually **worked** 17 items: the overview correctly says 17 tried.
- **Fix:**
  - the run detail's items table, its counts, the timeline and the per-item metrics list only items with an attempt of 1 or more worked in that run (`attemptsWorkedInRun` in `src/ledger/db.ts` already gives exactly that);
  - check `listWorkedItems`/`itemsWorkedInRun` and every caller in `src/dashboard/` and `src/report/` for the same mistake. A closeout-only touch must never count as "worked".
  - If showing closeouts is useful, put them in a separate small panel, "Closed out in this run (36)", collapsed by default.
- **Test:** a night run that closes out bench copies and works 2 live items lists exactly the 2 items. The closeout panel lists the copies.

## 2. Overview: the middle row of panels is too short
- "Why fixes were rejected", "Most touched files" and "Experiments" each show only two rows inside scroll boxes about 60px tall, with file names cut to "src/languag…".
- **Fix:**
  - give that row a minimum height of 220px, and let the kept-fixes table below take the remaining space (minimum 240px);
  - at heights where both don't fit, fall back to page scroll as already defined;
  - show the full file path in Most touched files, truncating in the middle (`src/languages/…/roboconf.js`) only past the column width, with the full path in a `title`;
  - the Experiments panel must show its headline, interval bar and the memory line without scrolling at 1440×900.

## 3. Usage: small panels are squeezed and scroll sideways
- Per agent, Cost per kept fix, Tokens per attempt and Fixer budget per run are clipped, with horizontal scrollbars and labels cut ("night-2026-…").
- **Fix:**
  - lay the page out as: the KPI strip; then **Per agent** as a full-width table; then a row of two charts (Tokens per run, Tokens per attempt); then a row of two (Cost per kept fix, Fixer budget per run); then Top spenders;
  - every panel at least 200px tall;
  - no horizontal scroll at 1200px width or more;
  - run ids never truncated below 18 characters.
- **Test:** the usage page's structure has those rows in that order.

## Scope
- `src/dashboard/*`, `src/ledger/db.ts` (read helpers only), `src/report/*` only if it has the closeout mistake, and new tests.
- Don't edit existing tests. If one blocks a fix, stop and report it. No NOSONAR. Keep duplication low.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.
