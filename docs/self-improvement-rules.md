# Self-improvement rules

`npm run improve -- --config <path> [--dry-run]` runs one cycle: write new guidance, test it against
the guidance in use, adopt or reject it by a fixed rule, and record everything. With
`improve.enabled` true, a timer runs it at 06:50 IST.

## What the crew may change

Only the guidance paragraph given to the fixer: one paragraph of 20 to 150 words, stored as `crew-<n>`.
Guidance named `baseline` or `v2` was written by people.

## What the crew may not change

Its own test rule, its limits, its checks, the gatekeeper and its code. Guidance that asks for a
suppression, an edited test, a disabled rule or a broken limit is rejected before it is stored.

## Test issues and train issues

- The writer learns from rejected live fixes. Those are the train items, recorded with the version.
- A test issue is a live issue the crew has already finished (kept or rejected) that SonarQube still
  reports. It is never a train item of the version under test, of the versions it was based on, or of
  the guidance in use, nor a retry of one (same rule and file). It is not reserved for a benchmark.
  There is at most one per rule and file.
- Each cycle's test issues are stored as the set `improve-<cycle>`. Items in any set are never used to
  write later guidance, and are not requeued.

## Fixed numbers

| name | value | meaning |
| --- | --- | --- |
| `MIN_PAIRS` | 15 | counted pairs needed |
| `MIN_DISCORDANT` | 5 | pairs where only one arm kept its fix |
| `MIN_EFFECT` | 4 | gain needed, in points |
| `ALPHA` | 0.05 | one-sided exact McNemar level |

Adopted only when all four hold. Rejected when the new text does worse at the same level. Anything
else is not adopted. The fixer runs with repair off and lessons off in both arms.

## The record

The plan (texts and their sha256, test and train items, the numbers above, fixer model, crew commit)
is written to the ledger before the first test launch. `.nightshift/runs/improve-<cycle>/` holds
`events.jsonl` (plan, results, decision, in that order) and `improve-report.md`. The test's own log is
in `.nightshift/runs/test-bench-improve-<cycle>/`.

A version is tested once and never retested after a decision. If a test stops at `improve.maxMinutes`,
`improve.maxLaunches` or an interruption, there is no decision and the next cycle continues it. If the
guidance in use changes during a test, the cycle ends without adopting.

## Limits of this

- One candidate per cycle.
- The tests are small, so a real but modest gain will often go unnoticed.
- There is a 5% chance per cycle of adopting something that does not help.
- The repair rule was set after its first benchmark was seen; later runs are what test it.
