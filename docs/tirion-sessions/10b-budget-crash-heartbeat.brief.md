# Brief 10b: Tirion budget, circuit breaker, crash loop, heartbeat and step deadlines

## Goal

Make an unattended night safe to leave alone: a Tirion run budget, a circuit
breaker for a provider that stopped working, an end for items that keep
crashing the process, a heartbeat, and step deadlines that respect the window.

## Context

- Read `AGENTS.md` first, then `src/night.ts`, `src/crew/window.ts`,
  `src/crew/steps.ts` (`fixed` at about line 136, `sonarChecked` at about line
  308), `src/crew/attempt.ts`, `src/ledger/db.ts` (`incrementRunsUsed` exists
  but nothing calls it; `interruptRunning`), `src/reasons.ts`.
- `fixer_state(run_id, runs_used, stopped_reason)` exists in the schema.
- The window from brief 10a gives `start`, `drainBy` and `attemptCutoff`.

## Scope

1. **Budget.** The budget is `tirion.runsPerNight` per run id.
   - `runs_used` goes up in the same SQLite transaction that marks step 3
     (`fixed`) as started, each time Tirion is actually launched (not when
     step 3 returns a stored result).
   - Before launching Tirion, if `runs_used >= runsPerNight` or
     `stopped_reason` is set, step 3 does not launch Tirion. The attempt ends
     with a new reason `BUDGET_SPENT` (not retryable, does not count toward a
     pause; sentence: "The night's fixer budget was used up.").
   - The loop starts no new item once the budget is spent or the fixer is
     stopped. Items already past step 3 still finish. The heartbeat, the
     scout and `queue_empty` waiting keep running until the window ends.
2. **Circuit breaker.** If 2 Tirion launches in a row (within this run) each
   end within 60 seconds with total usage tokens below 1,000 (or no usage),
   set `stopped_reason = 'circuit_breaker'` and write a `needs_you` event:
   "The fixer failed twice in a row within a minute; it may have hit a usage
   limit or lost its sign-in." This must not match on any wording of the
   error.
3. **Crash loop.** In start-up repair, on a `night-` run only (already how
   `interrupted_count` works), a step whose `interrupted_count` reaches 2 ends
   the item: write the attempt's outcome with reason `CRASH_LOOP` (no new
   Tirion run), and the loop sends the item to `closeout`. Other run kinds
   never produce `CRASH_LOOP`.
4. **Stopped between.** At start, if the latest earlier `process_started` (any
   run id) has no later `process_exited`, write `stopped_between` with the
   time of the last event before now (usually a heartbeat) and now.
5. **`process_started` detail** also holds the Tirion version: run
   `<tirion.bin> --version` once (absolute path from config), 10 s timeout,
   store the first line or `"unknown"`.
6. **Heartbeat.** Every 30 seconds while the process is alive, a `heartbeat`
   event with `{ queued, inFlightItem, step }` (current item id and step, or
   null). Use a timer that does not keep the process alive (`unref`) and is
   cleared before `process_exited`. The interval and clock are injectable for
   tests.
7. **Step deadlines.**
   - Step 3 is never started or restarted after `attemptCutoff`; the attempt
     ends with `WINDOW_END`.
   - Step 7's deadline is the smaller of (its `first_started_utc` +
     `sonar.timeoutMinutes`) and `drainBy`. If `drainBy` is the one that cut
     it short, the reason is `WINDOW_END`, not `SONAR_TIMEOUT`.
   - `demo-` runs have no window, so only the first rule's own deadline
     applies.

## Tests (fakes, injected clock, no network)

- Budget: with `runsPerNight = 2`, the third item is not attempted; a step-3
  replay of a stored result does not count; `BUDGET_SPENT` outcome when the
  budget runs out between items that were already claimed.
- Circuit breaker: two fast, zero-usage fake Tirion runs stop the fixer and
  write `needs_you`; a fast run followed by a normal run does not.
- Crash loop: `interrupted_count` 2 on a `night-` run gives `CRASH_LOOP` and
  closeout without launching Tirion; the same on a `test-` run does not.
- `stopped_between` after a run with no `process_exited`; none after a clean
  exit.
- Heartbeat events appear at the fake interval and stop at exit.
- Step 3 after `attemptCutoff` gives `WINDOW_END`; step 7 cut by `drainBy`
  gives `WINDOW_END`.
- Existing tests still pass.

## Must not

No new dependencies, no `git commit`, no change to verdict rules other than
the two new reason codes, no change to SonarQube settings.

## Done when

    PATH=/usr/bin:$PATH npm run build
    PATH=/usr/bin:$PATH npm run typecheck
    PATH=/usr/bin:$PATH npm run lint
    PATH=/usr/bin:$PATH npm test

all exit 0.

Stop and report if blocked. Do not work around a failing check.
