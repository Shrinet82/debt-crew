# Brief 26b: count items in the run that worked on them

## Goal
Fix run attribution in the morning report and the dashboard. An item belongs to the run that **worked on it**, not the run that scouted it.

## Context
- `items.run_id` is set when the scout inserts the item: it is the run that **scouted** it.
  - Live items are scouted once and worked on in later runs.
  - On the real ledger, every live item has `items.run_id = 'test-b2'`, an early test run.
- The 6-hour night `night-2026-12-18` has 17 rows in `outcomes` with `run_id = 'night-2026-12-18'` and 0 items with that `items.run_id`.
  - So the morning report (`buildFacts` in `src/report/facts.ts`) shows 0 tried, "still ongoing" and 0 usage.
  - So does the new dashboard (`src/dashboard/data.ts`).
- Where the work is recorded:
  - `outcomes.run_id`, one row per attempt.
  - `events.run_id` together with `events.item_id`: each step's events.
  - Bench copies are inserted by the bench run itself, so for them both sources agree. Live items are the broken case.
- The bad spots:
  - `src/report/facts.ts` ~line 121: `SELECT id, status FROM items WHERE run_id = ? AND bench_of IS NULL`.
  - `src/report/facts.ts` ~line 177: `item_id IN (SELECT id FROM items WHERE run_id = ?)`.
  - `src/dashboard/data.ts` ~lines 78–94: joins `runs` on `i.run_id`. Check the rest of `data.ts` for other uses too.

## What to do
1. Add one shared read helper, for example `itemsWorkedInRun(ledger, runId)` in `src/ledger/db.ts`. It returns the item ids that have an outcome or an item event with that `run_id`, in first-touched order.
2. Within a run, an item's result is **its last attempt with an outcome in that run**.
   - An item with events but no outcome in that run is in progress, or was cut by the window end.
   - Report it as it is reported today for that case.
3. Use the helper in `buildFacts` (tried/kept/rejected, the reasons, PRs, fixer usage, "still ongoing") and everywhere in `src/dashboard/data.ts`.
   - Dashboard runs list, run detail, overview totals, kinds filter, touch points, "now" panel: all attribute by work, not by `items.run_id`.
   - An item worked in two runs counts in each run's view. The overall totals count each item once, using its final attempt overall.
4. "Still ongoing" in the report must come from the run's own process events (`process_started` with no later `process_exited`), not from item status.
   - Nothing sets `runs.ended_utc`.
   - The dashboard already has this logic; share it rather than copying it.

## Scope
- `src/report/facts.ts`, `src/dashboard/data.ts`, `src/ledger/db.ts` (the helper), and new tests.
- Do not change any existing test.
  - If an existing test encodes the old scout-run attribution, stop and report which one and why. Don't edit it.
- Do not change the schema, CI, lint or the Sonar config. No NOSONAR. Keep duplication low: share helpers.

## Tests to add
- A live item scouted in run A and worked in night run B:
  - B's report counts it, with the right verdict, PR and reason;
  - A's report doesn't count it as tried.
- An item with attempt 1 REJECT and attempt 2 KEEP in the same night counts as kept once.
- An item worked in two runs appears in both run views, and once in the overall totals.
- The report for a run whose `process_exited` was recorded doesn't say "still ongoing".
- The dashboard overview on a fixture shaped like the real ledger (scout run ≠ work run) shows the right non-zero counts.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass, with no existing test changed.

Stop and report if something blocks you. Do not work around a failing check.
