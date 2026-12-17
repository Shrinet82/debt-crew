# Brief 10a: the night window and the night loop

## Goal

Turn `src/night.ts` from "run N items and exit" into the night loop: it works
inside a time window, refills the queue, waits when the queue is empty, and
ends cleanly at the window's end.

## Context

- Read `AGENTS.md` first, then `src/night.ts`, `src/ledger/db.ts`,
  `src/crew/attempt.ts`, `src/crew/closeout.ts`, `src/scouts/debt.ts`.
- All times are IST (UTC+05:30, no daylight saving). Use a fixed offset, not
  the machine's time zone.
- Config already has `window.start` ("23:30") and `window.drainBy` ("06:25"),
  `tirion.timeoutSeconds` (900) and `sonar.timeoutMinutes` (20).

### Run kinds (the run id's prefix sets the kind; `runKindOf` exists)

| Kind | Window start | Window end (`drainBy`) |
| --- | --- | --- |
| `night-` | run date at `window.start` | run date + 1 day at `window.drainBy` |
| `test-`, `chaos-` | now | `--until HH:MM` (IST); today, or tomorrow if that time has already passed today. Required for these kinds |
| `demo-` | none | none; only `--max-items` ends it |

- **Run date** of a `night-` run: the IST date the window started. If the
  process starts before 12:00 IST, the run date is the day before. The
  default run id is `night-YYYY-MM-DD` from that date (change
  `defaultRunId` to this rule; the format changes from `YYYYMMDD` to
  `YYYY-MM-DD`).
- **`attemptCutoff`** = `drainBy` − (`tirion.timeoutSeconds` +
  `sonar.timeoutMinutes` × 60 + 300) seconds.

## Scope

1. **`src/crew/window.ts`** (pure, `now` injected): `runDateOf(now)`,
   `windowFor(kind, now, options)` returning `{ start, drainBy, attemptCutoff }`
   as `Date`s (or nulls for `demo-`), and `canStartAttempt(window, now)`.
2. **Start rules in `runNight`:**
   - a `night-` run started before its `start` exits 0 and writes nothing
     (not even `process_started`);
   - a run started after `drainBy` does start-up repair, finishes any
     in-flight item from stored results (closeout), then exits 0.
3. **The loop** (replace the current `while`):
   1. Whenever fewer than 5 items are queued (queued items from earlier runs
      count), run the scout (the existing search and `planItems` code, moved
      into a function) and insert new items.
   2. Take the in-flight item (status `claimed`), else the next queued item
      (`nextItem`). For that item: replay attempt 1 (`runAttempt`), then
      `closeout`. Attempt 2 does not exist yet.
   3. Before starting an item that is not already in flight, check
      `canStartAttempt`. After `attemptCutoff`, no new item starts.
   4. **Nothing to do** (no queued and no in-flight item): write
      `queue_empty`, sleep, and run the scout again every 15 minutes until
      `attemptCutoff`. The process never exits early on a `night-` run, so the
      log covers the whole window. The sleep is injectable for tests.
   5. **Window end.** At `attemptCutoff`, stop taking items. When no item is
      in flight, or at `drainBy`, write `window_end` and exit 0.
   6. `--max-items` keeps its meaning: distinct items closed in this run. When
      reached, finish the current item and exit 0.
4. **Current run id everywhere.** Today `executeAttemptStep` takes the run id
   from `items.run_id` (the run that first queued the item), so a later run's
   steps, events and outcomes are logged under the old run. Pass the current
   run id from `runNight` through `runAttempt` and `closeout` into every write.
   `items.run_id` keeps meaning "first queued by".
5. **Severity.** Add `items.severity TEXT` (created in `schema.sql` for new
   ledgers; for an existing ledger add it with `ALTER TABLE` only if
   `PRAGMA table_info(items)` lacks it). The scout stores the highest
   SonarQube severity among the item's issues.
6. **Flags.** Add `--until HH:MM`. Keep `--config`, `--run-id`, `--max-items`.

## Tests (with an injected clock and the existing fakes, no network)

- `window.ts`: run date before and after 12:00 IST; `night-` instants;
  `test-` with `--until` later today and with a time already passed (tomorrow);
  `attemptCutoff` arithmetic; `demo-` has no window.
- A `night-` run before 23:30 writes nothing and exits 0.
- An item queued in run A and attempted in run B: its steps, events and
  outcome carry run B's id.
- No new item starts after `attemptCutoff`; the in-flight item still closes out.
- Empty queue: `queue_empty` events and scout calls every 15 (fake) minutes
  until `attemptCutoff`, then `window_end`.
- Refill: with 3 queued items, the scout runs again.
- Severity is stored.
- `test/resume.test.ts` runs real git and each test takes about 5 s, so it sometimes hits vitest's 5,000 ms default timeout. Give that file's tests a 30,000 ms timeout (per file, not globally).
- Existing tests still pass (update only tests that assert the old run id
  format or the old loop, and say which in your report).

## Must not

No new dependencies, no `git commit`, no change to the 8 attempt steps'
logic, verdicts or reason codes. No change to SonarQube settings.

## Done when

    PATH=/usr/bin:$PATH npm run build
    PATH=/usr/bin:$PATH npm run typecheck
    PATH=/usr/bin:$PATH npm run lint
    PATH=/usr/bin:$PATH npm test

all exit 0.

Stop and report if blocked. Do not work around a failing check.
