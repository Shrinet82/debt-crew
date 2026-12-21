# Brief 28b: visual fixes after reviewing the redesign

## Goal
Fix the layout problems found in screenshots of brief 28's redesign at a 1440×900 viewport. Keep the style lock (`.tastemaker/style-lock.md`) exactly as it is.

## Problems
1. **Benchmarks page, cards too narrow.**
   - The "Repair loop" card's by-reason table is clipped: the first column shows "ce reason", "D_FAIL", "E_FAILED", with a horizontal scrollbar.
   - The "Lessons memory" card's table also scrolls sideways.
   - **Fix:** stack the two big cards vertically at full content width (one per row) at all widths, so neither table scrolls sideways at 1200px or wider. Inside each card, put the headline visual on the left and the table on the right only when there is room; otherwise stack them.
   - No table on any page should need horizontal scroll at 1440px.
2. **Item page breadcrumb is broken.**
   - It renders "Runs / [empty] / 7be65c372a", with the run id wrapped onto a second line under the topbar.
   - **Fix:** the breadcrumb is one line, `Runs / <run id> / <item id>`, using the run that last worked on the item (fall back to the scout run), each segment linked except the last. It must never wrap: truncate with an ellipsis if it's too long.
3. **Repair interval bar placement** (Overview "Experiments" card and the Benchmarks "Repair loop" card).
   - The bar floats to the right of the headline at an arbitrary width.
   - **Fix:** put it full width under the headline, with small muted axis labels 0%, 50% and 100% under the track, the point value labelled above the point, and the interval ends labelled under the band ends.
4. **Lessons memory dot plot:** the right-hand labels wrap onto two lines ("85.0% / 95.0%").
   - **Fix:** one line, formatted like "85.0 vs 95.0%". Reserve a fixed label column wide enough for it, and give the label column of run names a fixed width too, so the dots line up across rows.
5. **Scan findings (HIGH)** in `src/dashboard/styles.ts` lines 36–37: replace `100vh` with `100dvh` (keep a `100vh` fallback line before it if you want).
6. **Night timeline:** make it easier to read.
   - Ticks are 28px tall with a 1px gap between neighbours.
   - When ticks would overlap (closer than 3px), stack them in up to 3 rows instead of drawing on top of each other.
   - Show the run's start and end times at the ends of the axis.
   - Under the strip, add a muted caption built from data: "17 decisions between 19:41 and 20:15 UTC, then idle until 01:05".

## Scope
- `src/dashboard/` presentation files and new tests only. No data, route or API changes.
- Don't edit existing tests. If one blocks a fix, stop and report it.
- No NOSONAR. Keep duplication low.

## Tests to add
- The bench page renders the two cards as full-width rows (for example a class or structure that a test can check).
- The item breadcrumb has exactly three segments with the run id from the worked-in run.
- The interval bar renders 0%, 50% and 100% axis labels.
- The dot-plot label uses "vs".
- No `100vh` without `100dvh` in styles.
- Overlapping timeline ticks get different rows.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass, with no existing test changed.

Stop and report if something blocks you.
