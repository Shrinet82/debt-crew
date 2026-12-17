# Brief 04: the ledger and resume-by-replay steps

## Goal

Add the SQLite ledger and an Omega attempt workflow whose steps are safe to
repeat: after a SIGKILL at any point and a restart, finished steps return
their stored result and only the interrupted step runs again.

## Context

- Read `AGENTS.md` first and follow it.
- The ledger is the **only** record of progress. Omega's own checkpoints and
  durable-run stores are **not** used. Omega runs the workflow; the ledger
  decides what is already done.
- Omega APIs: `defineWorkflow`, `toolStep`, and a runner, declared in
  `node_modules/@future-agi/omega-core/dist/framework.d.ts` and
  `dist/workflow.d.ts` (`AgentWorkflowRunner`). Read them before writing
  code. Each `toolStep` wraps a tool; you may need to define small tools for
  this. If tool steps cannot run synchronous SQLite work, stop and report
  (fallback: one toolStep that loops over the step functions).
- `better-sqlite3` is installed.

## Scope: files to create

1. `src/ledger/schema.sql` and `src/ledger/db.ts`
   - Open with WAL mode and `busy_timeout = 5000`. Create tables if missing.
   - Tables:
     - `runs(run_id PK, kind TEXT CHECK in night|chaos|test|demo, started_utc, ended_utc)`
     - `items(id PK, run_id, rule_key, file, issue_keys JSON, status, base_sha)`;
       status in `queued|claimed|kept|rejected|window_end`
     - `steps(item_id, attempt, step, status, interrupted_count INT default 0,
       result JSON, first_started_utc, finished_utc, PK(item_id, attempt, step))`;
       status in `pending|running|done|skipped|interrupted`
     - `outcomes(item_id, attempt, verdict, reason_code, human_decision,
       PK(item_id, attempt))`
     - `events(id INTEGER PK, ts_utc, run_id, type, item_id, attempt, step, detail JSON)`
     - `fixer_state(run_id PK, runs_used INT, stopped_reason)`
   - Functions (synchronous): `openLedger(path)`, `getStep`, `startStep`
     (sets `running`; sets `first_started_utc` only when it is null),
     `finishStep(…, status: 'done'|'skipped', result)`, `interruptRunning(runKind)`
     (marks every `running` step `interrupted`; increments
     `interrupted_count` only when `runKind === 'night'`; returns the rows),
     `recordOutcome` (`INSERT … ON CONFLICT DO NOTHING`), `recordEvent`,
     `listEvents(runId)`.
   - Timestamps: ISO UTC strings. Take `now()` as a parameter or option so
     tests can control it.
2. `src/crew/step.ts`: `runStep(ledger, key, fn)`. Reads the row; if `done`
   or `skipped`, records a `skipped_done` event and returns the stored result
   without calling `fn`. Otherwise `startStep`, then `await fn()`, then
   `finishStep`. Before calling `fn` and right after it returns, call
   `crashHook(step, 'before' | 'after_side_effect')`, which does
   `process.kill(process.pid, 'SIGKILL')` when the env var
   `DEBT_CREW_CRASH_AT` equals `<step>:<point>`. `fn` may return
   `{ status: 'skipped', result }` to finish as skipped.
3. `src/crew/attempt.ts`: the attempt workflow, built with `defineWorkflow`
   and 8 `toolStep`s named, in order: `claimed`, `worktree`, `fixed`,
   `local_checks`, `pushed`, `pr_opened`, `sonar_checked`, `verdict`. Each
   step calls `runStep` with a step function taken from an injected
   `AttemptDeps` object (`{ claimed: (ctx) => …, worktree: …, … }`). Real
   step functions come later; this brief only builds the frame. Export
   `runAttempt(ledger, deps, { itemId, attempt })`.
   - **Steps 4 to 7 decide on entry:** if step `fixed` or `local_checks` has
     a stored result with `ok: false`, the step returns `skipped` without
     calling its dep.
4. `test/fakes/attempt-deps.ts`: fake deps whose side effects append a line
   to a file (one file per step), so tests can count how many times each
   side effect ran. A fake can be told to fail at `fixed` or `local_checks`.
5. `test/ledger.test.ts`: each ledger function, including `first_started_utc`
   not being reset, `interruptRunning` counting only for `night`, and
   `recordOutcome` being idempotent.
6. `test/resume.test.ts`: run the workflow in a **child process** (a small
   test entry script under `test/fakes/` started with `node`; build it with
   tsx-free plain ESM, or compile it with the main build, whichever works
   with the current setup) with `DEBT_CREW_CRASH_AT` set, then run it again
   without the variable, against the same ledger file. For crash points
   `fixed:after_side_effect`, `pushed:after_side_effect` and
   `verdict:after_side_effect`, and for `fixed:before`, assert:
   - the first run died by SIGKILL;
   - after the second run every step is `done` or `skipped`;
   - each side effect ran at most twice, and only the crashed step's side
     effect ran twice;
   - exactly one outcome row exists.
   Plus: with the fake failing at `local_checks`, a crash at
   `local_checks:after_side_effect` and a restart never run the `pushed`
   side effect.

## Must not

- No new dependencies unless you stop and ask first. No `git commit`. Do not
  edit tests you did not write.

## Done when

    PATH=/usr/bin:$PATH npm run build
    PATH=/usr/bin:$PATH npm run typecheck
    PATH=/usr/bin:$PATH npm run lint
    PATH=/usr/bin:$PATH npm test

all exit 0. Report coverage for `src/ledger/db.ts`, `src/crew/step.ts` and
`src/crew/attempt.ts`, and say in one sentence how the Omega workflow runner
is driven.

## If blocked

Stop and report. Do not use Omega checkpoints to work around a problem.
