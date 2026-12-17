# Brief 16: benchmark statistics and report

## Goal

Turn benchmark checkpoints into a fixed, pre-registered verdict per
checkpoint and a table across checkpoints, so the README can say exactly how
much memory helped, or that it did not.

## Context

- Read `AGENTS.md` first, then `src/cli/bench.ts` and the benchmark columns
  from brief 15, `src/ledger/db.ts`, `src/reasons.ts`.
- The rule below is pre-registered in `docs/benchmark-prereg.md` (written by
  the author, not by you). Implement it exactly.

## Scope

1. **`src/memory/bench-stats.ts`** (pure):
   - Input: pairs `{ itemId, withResult, withoutResult }` where a result is
     `{ kept: boolean, reason: string | null, tokens: number | null,
     seconds: number | null }`.
   - **Excluded pairs:** either run's reason is one of `CONFIG_ERROR`,
     `WINDOW_END`, `BUDGET_SPENT`, `ITEM_STALE`, `SONAR_TIMEOUT`,
     `GITHUB_UNAVAILABLE`, `CRASH_LOOP`, `RULE_PAUSED`, or a run is missing.
     Counted and listed, not tested. Codes missing from `reasons.ts` are
     matched as plain strings; do not add them there.
   - `n` = counted pairs; `b` = pairs where only `with` was kept; `c` = pairs
     where only `without` was kept.
   - `effect` = `(b − c) / n × 100` percentage points (null if `n` = 0).
   - `pHelps` = one-sided exact McNemar: P(X ≥ b) for X ~ Binomial(b + c,
     0.5). `pHarms` = P(X ≥ c). Compute exactly with integers or log
     factorials; no approximation.
   - `interval`: 95% exact (Clopper-Pearson) interval for the share of
     discordant pairs won by `with`, converted to an effect interval:
     `(2 × share − 1) × (b + c) / n × 100`.
   - Verdict: `not_testable` if `n < 15` or `b + c < 5`; else `memory_helps`
     if `effect >= 4` and `pHelps < 0.05`; else `harm_signal` if
     `pHarms < 0.05`; else `inconclusive`.
   - Also: kept rate per arm, mean paired difference in tokens and seconds
     (pairs where both are known).
2. **`npm run bench:report -- --label <label>`** (`src/cli/bench-report.ts`):
   builds pairs from the copies of that checkpoint, writes
   `.nightshift/runs/test-bench-<label>/benchmark.md` and prints it. The file
   has: the verdict, `n`, `b`, `c`, effect with interval, both p-values,
   excluded pairs with reasons, kept rate per arm, token and time
   differences, the memory snapshot size and hash, and a per-item table
   (item, with, without, reasons).
3. **`npm run bench:compare`**: one table, one row per checkpoint label in
   run order: snapshot size, kept rate with, kept rate without, effect,
   interval, verdict. Written to `.nightshift/runs/benchmark-summary.md`.

## Tests

- Exact p-values against hand-computed values: (b=6, c=1) → pHelps =
  8/128 = 0.0625; (b=8, c=1) → 10/512 = 0.01953125; (b=0, c=0) handled.
- Each verdict reached by a fixture; `not_testable` edges (n = 14, b + c = 4).
- Exclusions counted and not tested.
- Clopper-Pearson interval against known values (for example 8 of 9:
  about 0.518 to 0.997).
- Report and compare output from a fixture ledger.
- Existing tests still pass.

## Must not

No new dependencies, no `git commit`, no change to verdict rules or
SonarQube settings.

## Done when

    PATH=/usr/bin:$PATH npm run build
    PATH=/usr/bin:$PATH npm run typecheck
    PATH=/usr/bin:$PATH npm run lint
    PATH=/usr/bin:$PATH npm test

all exit 0.

Stop and report if blocked. Do not work around a failing check.
