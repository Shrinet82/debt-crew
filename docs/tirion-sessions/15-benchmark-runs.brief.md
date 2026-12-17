# Brief 15: the memory benchmark (paired replay on held-out items)

## Goal

Measure whether memory helps the fixer. A fixed set of held-out items is
fixed twice at each checkpoint, from the same commit: once with memory and
once without. Checkpoints run before the first night and after each night,
so the result shows whether the memory the nights build makes the fixer
better.

## Context

- Read `AGENTS.md` first, then `src/night.ts`, `src/crew/attempt.ts`,
  `src/crew/closeout.ts`, `src/crew/env.ts` (`branchName`, labels),
  `src/memory/` (briefs 12 to 14: `listMemoryOutcomes`, `buildMemoryIndex`,
  the `memory` sub-step and `withMemory`), `src/ledger/db.ts`,
  `src/ledger/schema.sql`.
- Most queued items are rule `javascript:S8786`.
- Benchmark work runs through the same 8 attempt steps as a night, so a
  result means the same thing: KEEP = tests, limits, SonarQube quality gate
  and target issue all passed.

## Scope

1. **Schema** (add with `PRAGMA table_info` checks for existing ledgers, and
   in `schema.sql` for new ones):
   - `benchmark_items(item_id TEXT PRIMARY KEY, reserved_utc TEXT NOT NULL)`;
   - `items.bench_of TEXT` (the original item id, for benchmark copies),
     `items.bench_label TEXT`, `items.bench_arm TEXT` (`with` or `without`).
2. **Reserve: `npm run bench:reserve -- --count 20 --rule javascript:S8786`**
   (`src/cli/bench-reserve.ts`). Picks queued items of that rule that have no
   outcome, ordered by `sha256(item id + ":20261217")`, takes `count`, and
   inserts them into `benchmark_items`. Refuses to run twice (prints the
   existing set). Night runs never pick a reserved item: the loop's
   next-item choice skips them.
3. **Run a checkpoint: `npm run bench -- --label <label> --until HH:MM`**
   (`src/cli/bench.ts`), where `label` is lowercase letters, digits and `-`
   (for example `baseline`, `after-night-1`).
   - Run id `test-bench-<label>`. Refuses a label that already has a run.
   - Builds the memory snapshot once at start from `listMemoryOutcomes`,
     which must leave out every outcome of a benchmark copy (`bench_of` not
     null). Writes `memory_snapshot`.
   - For each reserved item, creates two copy items with ids
     `<item id>-<label>-with` and `<item id>-<label>-without` (same rule,
     file, issue keys and `base_sha` as the original, `bench_of`,
     `bench_label`, `bench_arm` set).
   - Order: items in reserve order; within an item, the arm whose
     `sha256(item id + ":" + label)` first byte is even runs first.
   - Each copy runs attempt 1 (no attempt 2) and closeout, like a night item,
     with `withMemory` true for `with` and false for `without` (no rule
     record, no examples; the `memory` sub-step still records what was
     withheld, with `withMemory: false`).
   - Budget: `2 × count` Tirion runs; the window from `--until`.
   - **Closeout for copies always** closes the pull request with label
     `debt-crew-bench` (added at step 6 instead of `debt-crew`) and deletes
     the branch, whatever the verdict. The item status is still `kept` or
     `rejected` from the verdict.
   - Resume works as for any run (same run id re-run continues).
4. **Retrieval for originals** is unchanged. Retrieval for a copy excludes the
   original item's rows and every benchmark copy.

## Tests (fakes, no network)

- Reserve: deterministic set; refuses a second reserve; the night loop skips
  reserved items.
- Checkpoint: creates the two copies per item with the right fields; arm
  order by hash is stable; `without` prompt has no record and no examples
  but its `memory` row records what was withheld; copies never appear in
  `listMemoryOutcomes`; closeout closes and deletes even on KEEP; label
  `debt-crew-bench`; a kill and re-run of the same label continues without
  repeating finished steps; a reused label is refused.
- Existing tests still pass.

## Must not

No new dependencies, no `git commit`, no change to verdict rules, no change
to SonarQube settings.

## Done when

    PATH=/usr/bin:$PATH npm run build
    PATH=/usr/bin:$PATH npm run typecheck
    PATH=/usr/bin:$PATH npm run lint
    PATH=/usr/bin:$PATH npm test

all exit 0.

Stop and report if blocked. Do not work around a failing check.
