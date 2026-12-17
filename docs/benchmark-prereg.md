# Memory benchmark: pre-registered rule

Written before the first checkpoint runs. Not changed afterwards.

## Question

On the same item, from the same commit, does the fixer pass more often with
memory (the rule record and up to 3 retrieved past fixes) than without it?

## Items

20 queued items of rule `javascript:S8786` with no earlier outcome, chosen by
`sha256(item id + ":20261217")` order (`npm run bench:reserve`). Night runs
never work on them.

## Checkpoints

`baseline` before the first night, then `after-night-1`, `after-night-2`, and
so on. At each checkpoint every item is fixed twice, `with` and `without`
memory, from its stored base commit, through the normal attempt steps. The
arm that runs first is chosen by `sha256(item id + ":" + label)`. The memory
used by `with` is a snapshot of all night and test outcomes at the start of
the checkpoint; benchmark outcomes never enter memory.

## Result per run

1 if the verdict is KEEP (build, tests, lint, diff limits, SonarQube quality
gate, target issue gone), else 0.

## Excluded pairs

A pair is left out if either run ended with `CONFIG_ERROR`, `WINDOW_END`,
`BUDGET_SPENT`, `ITEM_STALE`, `SONAR_TIMEOUT`, `GITHUB_UNAVAILABLE`,
`CRASH_LOOP` or `RULE_PAUSED`, or did not run. Excluded pairs are listed.

## Test

- `n` counted pairs; `b` pairs only `with` passed; `c` pairs only `without`
  passed.
- Effect `(b - c) / n` in percentage points, with a 95% exact interval.
- One-sided exact McNemar test.
- Verdict:
  - `not_testable` if `n < 15` or `b + c < 5`;
  - `memory_helps` if the effect is at least 4 points and p < 0.05;
  - `harm_signal` if the reverse test gives p < 0.05;
  - `inconclusive` otherwise.

## Reporting

Every checkpoint is reported, whatever its verdict, with `n`, `b`, `c`, the
effect, the interval and both p-values (`npm run bench:report`,
`npm run bench:compare`).
