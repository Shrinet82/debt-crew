# Brief 40b: the self-improvement loop runs by itself, and its log can be audited

## Goal
Second half of the loop. One command, `npm run improve`, does a full cycle with nobody involved: write new guidance (brief 40a), test it against what the crew uses now, adopt or reject it by the fixed rule, record everything. A timer runs it after each night. An outside reader must be able to check every claim from the ledger and the exported log.

## Already built (brief 40a, committed on this branch)
`src/adapt/writer.ts` (`writeGuidance`, `selectFailures`), `src/adapt/guidance-check.ts`, `src/adapt/effective.ts` (`resolveHint`), `bench --compare hint --variant crew-<n>` with `against`. Reuse them.
If the hint in use changes while a test is running, the decision must not adopt: end the cycle with `improve_incomplete`, reason `hint_in_use_changed`.

## One cycle (`src/adapt/improve.ts`)
States are recorded as events, and a restart continues from the last finished state without repeating a model call or a finished test pair.
1. **write:** call the prompt writer of 40a. `not_enough_failures` or `rejected_by_checks` ends the cycle with an `improve_skipped` event and its reason. If an untested crew candidate already exists, test that one instead of writing another.
2. **plan:** pick the test issues and record `improve_plan` **before any test launch**: cycle number, variant, sha256 of the new text, the `against` name and sha256 of its text, the ordered test item ids, the train item ids, the rule (`MIN_PAIRS`, `MIN_DISCORDANT`, `MIN_EFFECT`, `ALPHA` as numbers), the fixer model, repair 0, lessons off, and the crew's git commit.
   - Test issues are live items this crew has already finished (kept or rejected), **never one of the train items**, not benchmark-reserved, one per file and rule. Prefer items with the same rules as the train items, then most recent. Take `improve.testItems` (default 16). Fewer than `MIN_PAIRS` available: `improve_skipped` with reason `not_enough_test_items` and the count.
   - Store them as a named set `improve-<cycle>`.
3. **test:** run the existing `bench --compare hint` path in-process with that set, label `improve-<cycle>`, repair off, lessons off, no pause between items. Same guards, same gatekeeper, own copies and PRs, closed at the end as other bench copies are.
   - Stop starting new pairs when `improve.maxMinutes` (default 150) or `improve.maxLaunches` (default 40) is reached. An unfinished test gives no decision: `improve_incomplete`, continued by the next cycle.
4. **decide:** the existing `decideAdaptation(ledger, "prompt_hint", label)`. **Do not change its rule.** Record `improve_decided` with status, verdict, effect, b, c, p, n.
   - A variant is tested once. It is never retested after a decision.
5. **export:** the cycle has its own run id `improve-<cycle>` and is exported with the existing `exportRun`, so `events.jsonl` holds plan, results and decision in order. Write `improve-report.md` beside it: old text, new text, why, what it learned from, per-issue results for both arms, the numbers, the decision, and one plain sentence. For anything but an adoption that sentence says so directly, for example: "Not adopted: the test did not show a gain."

## Command and timer
- `npm run improve -- --config <path> [--dry-run]`. Dry run does step 1 with the writer's dry run and prints the plan; it stores nothing and launches nothing. Exit 0 for any honest outcome, including rejected and skipped.
- Config block `improve: { enabled: false, testItems: 16, maxMinutes: 150, maxLaunches: 40 }`, optional. When disabled the command prints that and exits 0, except with `--dry-run`.
- It takes the same `crew.lock` as the night.
- `systemd/debt-crew-improve.service` and `.timer` (06:50 IST, after the 06:35 report), in the style of the existing units. `scripts/install-units.sh` already copies the folder. The setup wizard enables it only when `improve.enabled` is true.

## Where it shows
- **Self-improvement page:** a "Cycles" list: number, date, variant, outcome, n, b/c, p, effect with interval; opening one shows old and new text side by side, the reason, train and test items, and the plan's recorded time next to the first launch's time. Say who wrote each hint: "written by people" for `baseline` and `v2`, "written by the crew" for `crew-<n>`.
- The chat's `get_adaptations` tool includes cycles.
- **`docs/self-improvement-rules.md`:** what the crew may change (this guidance text only), what it may not (its own test rule, limits, checks, code), how test issues are kept apart from train issues, the fixed numbers, and the limits: one candidate per cycle, small tests, a 5% chance per cycle of adopting something that does not help, and the repair rule having been set after its first benchmark.

## Scope
`src/adapt/*`, `src/cli/improve.ts`, `src/config.ts` and the example config (the block), `src/bench/*` (only what running in-process needs), `src/ledger/db.ts` (helpers), `src/runlog.ts` if the export needs the run kind, `src/dashboard/*`, `src/agents/crew-chat.ts`, `systemd/*`, `src/setup/*` (the timer), `docs/self-improvement-rules.md`, `package.json` (script), new tests.
Do not change any threshold or decision rule. Do not edit existing tests, except an exact list or count that must grow by one (say which). No new dependencies. No NOSONAR. Do not run a real model, crew run or benchmark.

## Tests (fake fixer, fake Sonar, fake model)
- A full cycle that adopts, one that rejects, one inconclusive; the next night's prompt changes only after the adoption.
- `improve_plan` is recorded before the first fixer launch, with hashes that match the texts used in the prompts.
- Test items never include train items or reserved items.
- Too few failures; too few test items; checks failing: each skips with its reason and launches nothing.
- Crash after write, after plan and mid-test: a rerun repeats no model call and no finished pair, and a tested variant is never retested.
- The time and launch limits give `improve_incomplete`, no decision.
- The export has plan, results and decision in order, and the report's numbers equal the ledger's.
- Disabled config; dry run stores nothing.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass. Run the full suite once at the end; use the new test files while working.
