# Brief 25b: remove the duplicated run setup in repair replay

## Goal
Make `src/bench/repair-replay.ts` and `src/bench/bench.ts` share their run-setup code, so the SonarQube Cloud duplication check on PR #9 passes.

## Context
- SonarQube Cloud failed the quality gate on PR #9. New-code duplication is 5.6%, and the limit is 3%. All other gate conditions pass.
- The duplicated blocks it reports are:
  - `repair-replay.ts` 263–280 = `bench.ts` 199–216. This covers the run id, `nowMs`/`now`, the data dir, the secrets list, `openLedger` with redacted event logging, and the "label already has a run" refusal.
  - `repair-replay.ts` 284–302 = `bench.ts` 225–243. This is the `exit(code)` closure (process_exited event, `exportRun`, `closeLedger`).
  - `repair-replay.ts` 304–333 = `bench.ts` 251–280. This covers `windowFor("test", …)`, pushing the secrets, building the `CrewEnv`, and the `ConfigError` / `--until` catch.
- Both commands then call `createRun(ledger, runId, "test")` and record `process_started`. Share that too if it fits naturally.
- Only the config tweaks differ:
  - bench sets `repair.maxRounds`, `tirion.runsPerNight` and `memory.lessons`;
  - repair replay sets `repair.maxRounds` to `REPAIR_ROUNDS` and its own fixer budget.

  Pass these in, for example as a `configure(loaded) => config` callback.
- The "kind" refusal also differs: bench refuses a repair label, and repair replay refuses a with/without label. Keep each command's own message.

## Scope
- You may change `src/bench/bench.ts` and `src/bench/repair-replay.ts`, and add one new module under `src/bench/` (for example `run-setup.ts`) for the shared helper.
- Behavior must not change: the same exit codes, the same messages, the same events, the same order of ledger writes.
- Do not change any test, the quality gate, CI or the Sonar config. Do not add NOSONAR or exclusions.
- Do not try to duplicate-check by hand beyond what is listed above. Just remove these three copies.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass, with 426 or more tests and no test changed.

Stop and report if something blocks you. Do not work around a failing check.
