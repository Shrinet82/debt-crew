# Brief 39: pause between issues, and an honest line about how rules were set

## Goal
1. The night run can wait a configured time between issues, and says so openly in its log and report.
2. The Self-improvement page stops claiming every rule was pre-registered.

## 1. Pacing
- **Config** (`src/config.ts`): optional `window.minutesBetweenItems`, a number from 0 to 60, default 0. Add it to `debt-crew.config.example.json` as 0.
- **`src/night.ts`:** after an item is closed out, when the setting is above 0, wait that long before starting the next item.
  - Never wait before the first item, and never between an item's first attempt and its own repair attempt.
  - Never wait past the point where no new attempt can start (`window.attemptCutoff`): use the shorter of the two.
  - No wait for demo runs, and none when `startedLate` ends the loop.
  - Use the existing injected `sleep` and `nowMs`, so tests need no real time. The heartbeat must keep running during the wait.
  - Record one `paced_wait` event per wait: `{ minutes, reason: "configured pause between issues" }`.
  - After a crash or restart, don't add an extra wait before resuming an item already claimed.
- **Process start event:** include `minutesBetweenItems`.
- **Morning report** (`src/report/facts.ts`, `template.ts`): when pacing was on, one line: "Paced run: the crew waited N minutes between issues by configuration (M waits)."

## 2. Honest wording
- `src/dashboard/adapt-page.ts` has `ADAPT_EXPLAINER = "The crew changes how it works only when a pre-registered benchmark shows the change helps."`
- For the repair loop that is false: its pass mark (`REPAIR_ADOPT_MIN`) was written on 21 Dec 2026, after the `repair1` benchmark of 20 Dec 2026.
- Change the explainer to: "The crew changes how it works only when a benchmark passes a fixed rule."
- On the repair row, when its evidence label is `repair1`, show the note: "Rule set after this benchmark was seen; later runs test it."
- In `src/adapt/gate.ts`, correct the comments that call the repair rule pre-registered, with the same two dates. **Don't change any threshold or decision logic.**

## Scope
The files above and new tests. Don't edit existing tests, except one that asserts the exact old explainer text; list it if so. No new dependencies. No NOSONAR. Don't start any crew run or benchmark.

## Tests
- Default 0: no waits and no `paced_wait` events.
- 10 minutes with 3 items: exactly 2 waits between them, with an injected clock.
- The wait is shortened at the cutoff.
- No wait between a first attempt and its repair.
- The report line appears only when pacing was on.
- The new explainer and the repair note render.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.
