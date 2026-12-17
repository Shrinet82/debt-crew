# Brief 12: outcome memory (what each attempt did) and human decisions

## Goal

Store, for every attempt's outcome, what the fix was (diff, code context,
issue messages, pull request) in one crash-safe write, and import the
person's later decision (merged or closed) for kept pull requests. This is
the memory that later briefs retrieve from.

## Context

- Read `AGENTS.md` first, then `src/ledger/db.ts` (`openLedger`,
  `recordOutcome`, `listOutcomes`), `src/ledger/schema.sql`,
  `src/crew/attempt.ts` (`recordVerdictOutcome`), `src/crew/steps.ts`,
  `src/crew/pure.ts` (`numberedExcerpt`), `src/clients/git.ts`,
  `src/clients/github.ts` (`findPullRequestsByHead`), `src/crew/env.ts`
  (`branchName`), `src/reasons.ts`.
- The real ledger at `.nightshift/ledger.sqlite` has rows that must survive.
- Every outcome today is written through `recordOutcome` with
  `ON CONFLICT DO NOTHING`. Find every caller (verdict, and any written by
  the crash-loop, budget or window code).

## Scope

1. **Migration in `openLedger`**, inside `BEGIN IMMEDIATE`, keyed by
   `PRAGMA user_version` (apply only when it is below 1, then set it to 1), so
   two processes opening the ledger cannot both apply it:

   ```sql
   ALTER TABLE outcomes ADD COLUMN run_id TEXT;
   ALTER TABLE outcomes ADD COLUMN rule_key TEXT;
   ALTER TABLE outcomes ADD COLUMN file TEXT;
   ALTER TABLE outcomes ADD COLUMN lines_changed INTEGER;
   ALTER TABLE outcomes ADD COLUMN diff TEXT;
   ALTER TABLE outcomes ADD COLUMN context TEXT;
   ALTER TABLE outcomes ADD COLUMN issue_messages TEXT;
   ALTER TABLE outcomes ADD COLUMN pr_number INTEGER;
   ALTER TABLE outcomes ADD COLUMN created_utc TEXT;
   ALTER TABLE outcomes ADD COLUMN decided_utc TEXT;
   ALTER TABLE outcomes ADD COLUMN detail_error TEXT;
   ```

   A brand-new ledger gets the same columns (create the table with them and
   set `user_version` to 1). If a column already exists (for example the
   severity work done earlier used `PRAGMA table_info`), skip that one
   statement. `human_decision` already exists.
2. **One write path: `writeOutcome(ledger, outcome)`** replaces every
   `recordOutcome` call. It inserts verdict, reason and detail in one
   statement:
   `INSERT ... ON CONFLICT (item_id, attempt) DO UPDATE SET` each detail
   column `= COALESCE(outcomes.<col>, excluded.<col>)`. `verdict`,
   `reason_code` and `created_utc` never change once written.
3. **`readOutcomeDetail(ctx)`** in `src/memory/detail.ts`, called before the
   write, never throws:
   - `run_id`: the current run id; `rule_key`, `file`: from the item;
   - `diff`: `git diff <base_sha> <fix sha>` in the target clone (fix sha from
     step 3's stored result), cut to 6,000 characters; null if step 3 made no
     commit;
   - `context`: `numberedExcerpt` of the issue lines read from `base_sha`
     (`git show <base_sha>:<file>`), cut to 3,000 characters;
   - `issue_messages`: JSON array of the messages in step 1's stored result;
   - `lines_changed`: from step 4's result; `pr_number`: from step 6's result;
   - on any error, the failing fields are null and `detail_error` holds a
     short message (tokens redacted).
   A replay of the verdict step fills fields that are still null.
4. **Decision import: `importHumanDecisions(ledger, github, runId)`** in
   `src/memory/decisions.ts`:
   - for each item, take its final outcome (highest attempt); if the verdict
     is KEEP, it has a `pr_number`, and `human_decision` is null, find the
     pull request with `findPullRequestsByHead(branchName(itemId))`;
   - merged → `merged`; closed without merge → `closed`; open → nothing;
   - the `UPDATE ... WHERE human_decision IS NULL` (also setting
     `decided_utc`) and a `human_decision` event are one transaction; the
     event is written only if a row changed;
   - a GitHub error writes `decision_import_failed` and returns normally.
   `night.ts` calls it once after start-up repair. Add `src/cli/memory-import.ts`
   and the npm script `memory:import`.
5. **Read helpers** for later briefs: `listMemoryOutcomes(ledger)` returns rows
   with a non-null `diff`, with all columns, from `night-` and `test-` runs.

## Tests

- Migration on a ledger built with the old schema and a few rows: rows kept,
  new columns null, `user_version` 1; opening twice is a no-op; two
  connections opening at once do not fail.
- `writeOutcome`: a second write with detail fills nulls but never changes the
  verdict; a detail read that fails first and succeeds on replay ends filled.
- `readOutcomeDetail` with a real temporary git repo: diff from `base_sha`,
  context excerpt, no commit gives null diff, a git error gives
  `detail_error` and no throw.
- Decision import with a fake GitHub client: merged; closed; open (no
  change); a crew-closed REJECT (ignored, not KEEP); GitHub error
  (`decision_import_failed`, no throw); a second import writes no duplicate
  event.
- Existing tests still pass.

## Must not

No new dependencies, no `git commit`, no change to verdict rules or the
attempt steps' order, no change to SonarQube settings.

## Done when

    PATH=/usr/bin:$PATH npm run build
    PATH=/usr/bin:$PATH npm run typecheck
    PATH=/usr/bin:$PATH npm run lint
    PATH=/usr/bin:$PATH npm test

all exit 0.

Stop and report if blocked. Do not work around a failing check.
