# Brief 25: repair replay benchmark

Goal: measure how often one repair round turns a real failed attempt into a kept fix, by replaying repair on every failed attempt already in the ledger.

Why: paired with/without runs on 16 items are dominated by the fixer's run-to-run randomness. Holding the failed first attempt fixed and varying only the repair round removes that noise: each replay starts from the exact failed commit and evidence the night produced.

Context:
- Read brief 24 (docs/tirion-sessions/24-repair-loop.brief.md) and its code first: repair rounds are later attempts of an item that start from the previous attempt's fix commit, with the failure evidence in the fixer prompt.
- Read src/bench/bench.ts, src/bench/report.ts, src/memory/bench-stats.ts (`clopperPearson` or equivalent), src/cli/bench*.ts, src/crew/closeout.ts, src/ledger/db.ts, src/memory/evidence.ts.
- Bench copies are items with `bench_of`, `bench_label`, `bench_arm`. They stay out of the retrieval memory; their PRs are closed and branches deleted at the end of a bench run. Reuse that cleanup.

Changes:
1. CLI `bench:repair --label <label> [--limit <n>] [--until HH:MM]` (npm script `bench:repair`, file src/cli/bench-repair.ts), run kind `test-` like `bench`.
2. Corpus: every outcome with verdict REJECT and a repairable reason (as in brief 24), on live items and bench copies, that is a first attempt (attempt 1), whose `fixed` step has a sha that `git cat-file -e <sha>^{commit}` finds in the target repo, and whose item is not itself a repair-replay copy. Order by item id then attempt; `--limit` takes the first n. Skip a source already replayed under this label (safe to rerun after a crash).
3. For each source attempt, create a copy item: `bench_of` = the root original item id (follow `bench_of` once if the source is a bench copy), `bench_label` = label, `bench_arm` = "repair". Copy the source attempt's step rows into the copy as attempt 1 unchanged, except the `worktree` path field, and mark them imported (an event `repair_seeded` with source item, attempt and reason is enough). Then let brief 24's repair decision run attempt 2 for the copy with `repair.maxRounds` = 1, with its own branch (`branchName(copyId)`) and its own PR. Memory step result: reuse the source's (no new retrieval), so only the repair round differs.
4. Record a `bench_config` event at start: kind "repair", label, corpus size.
5. Report: `bench:report --label <label>` detects kind "repair" and prints:
   - n replayed, repaired (attempt 2 KEEP), rate with a 95% Clopper-Pearson interval;
   - the same split by the source reason code;
   - excluded sources (missing commit, run errors, window end) with counts;
   - a table: source item, source reason, attempt 2 verdict and reason.
   Also write it to `.nightshift/runs/<runId>/repair-report.md` like the other bench reports.
6. Cleanup at the end, as bench does: close copy PRs, delete copy branches, mark copies closed.
7. Tests (fakes, no network): corpus selection (reasons, attempt 1 only, missing commit skipped, bench-copy source maps to root original), seeding copies attempt 1 rows, attempt 2 starts from the source fix sha with the evidence in the prompt, rerun skips done sources, report numbers and interval, cleanup.

Scope: src/, test/, package.json scripts. Do not change brief 24 behaviour except to expose what this needs, bench-stats thresholds, the lessons gate, CI or sonar settings.

Done when: `npm run build && npm run typecheck && npm run lint && npm test` all exit 0.

Stop and report if blocked. Do not work around a failing check.
