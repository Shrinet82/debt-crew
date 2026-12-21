# Brief 29f: finish brief 29e

## Goal
Finish brief 29e (`docs/tirion-sessions/29e-review-fixes.brief.md`, read it). The 29e sessions lost their provider stream 4 times. **Their uncommitted work is in the tree: keep it.**

## State (checked)
- Build, typecheck and lint pass. 5 tests fail, all from the new "worked items only" filter on run pages:
  - `test/crew-chat.test.ts`: "get_run returns a run's items…" (expects items a, b, c, d) and "find_items filters…" (expects `['d']` for reason LINT_FAIL);
  - `test/dashboard-data.test.ts`: "details a run's items" (expects 4 items, gets 3).
- **Cause:** fixture item `d` has an outcome **without a `run_id`**. Brief 26b's attribution rule gives such an outcome to the run of that attempt's latest item event, or to the item's scout run if there is none. The new filter skips that fallback, so `d` disappears.

## What to do
1. **Make "worked in run" use exactly the 26b attribution,** including the null-`run_id` fallback. Use the existing helper that already applies it (the one `attemptResults`/`buildFacts` use) rather than a new query.
   - An item is listed on a run page when at least one of its attempts (1 or more) is attributed to that run by that rule.
   - Bench copies and scouted items with **no** attributed attempt stay out, as 29e requires.
2. Don't edit those 5 tests. They encode the 26b rule, which still holds.
3. Check that brief 29e's four items are all done (per-agent rows, run page worked items, Overview scrolling and sizes, file name truncation), and add 29e's tests if they're missing.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass, with no existing test changed.
