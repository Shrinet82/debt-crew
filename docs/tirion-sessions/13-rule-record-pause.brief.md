# Brief 13: the rule record in the fixer prompt, and the rule pause

## Goal

Show the fixer how its earlier attempts on the same SonarQube rule went, and
pause a rule for an hour when it keeps failing, without throwing its items
away.

## Context

- Read `AGENTS.md` first, then `src/memory/` (from brief 12),
  `src/agents/fixer-prompt.ts` (it already accepts an optional `ruleRecord`),
  `src/crew/steps.ts` (the `claimed` and `fixed` steps), `src/crew/attempt.ts`
  (`shouldSkipOnEntry`), `src/night.ts` (the loop and `nextItem`),
  `src/ledger/db.ts`, `src/reasons.ts`.
- "Final outcome" means the outcome row of an item's highest attempt.

## Scope

1. **`ruleRecord(ledger, ruleKey)`** in `src/memory/record.ts`, over final
   outcomes of `night-` and `test-` runs: `{ kept, rejected, merged, closed,
   lastReasons }` where `lastReasons` is the reason codes of the 3 most recent
   rejections (newest first, by `created_utc`).
2. **Fixer prompt.** Change `FixerPromptInput.ruleRecord` to that shape and
   render it as one plain sentence under "## Track record for this rule", for
   example: "This rule so far: 6 kept, 2 rejected (TEST_FAIL,
   TARGET_ISSUE_PRESENT), 1 merged by a person, 0 closed by a person." With all
   counts 0: "No earlier attempts on this rule." The `fixed` step passes it.
   Add an optional `withMemory` flag to the prompt input (default true); when
   false, the record section is left out. (Brief 15 uses it.)
3. **Pause.** `pausedRules(ledger, runId, now)` in `src/memory/pause.ts`:
   - look at final outcomes written in the current run whose reason
     `countsTowardPause` or whose verdict is KEEP, per rule, newest first;
   - a rule is paused when its 3 most recent such outcomes are all
     rejections (no KEEP among them) and the newest of the 3 was written
     less than 60 minutes ago; the pause ends 60 minutes after that newest
     rejection;
   - return `[{ ruleKey, until }]`.
   - When a rule becomes paused, write one `rule_paused` event with the rule
     and `until` (once per pause, not on every check).
4. **Using the pause.**
   - The loop's next-item choice skips queued items whose rule is paused;
     they stay `queued`. If every queued item is paused, the loop waits as
     for an empty queue (the existing 15-minute wait), then checks again.
   - The scout passes the paused rules to `planItems` (it already accepts
     `pausedRules`).
   - Step 1 (`claimed`) checks again: if the rule is paused (a race), it sets
     the item back to `queued`, returns a not-ok result with reason
     `RULE_PAUSED`, and writes no outcome. `shouldSkipOnEntry` must skip every
     later step, including `fixed`, when `claimed` is not ok, and the verdict
     and closeout must not run for that item in this pass.
   - Add `RULE_PAUSED` to `reasons.ts` (not retryable, does not count toward
     a pause; sentence: "The rule was paused after repeated failures.").

## Tests

- `ruleRecord` counts and `lastReasons` order; old rows with null `rule_key`
  are ignored.
- Prompt: the sentence for normal and all-zero records; `withMemory: false`
  leaves the section out.
- Pause: 3 counting rejections in a row pause the rule for 60 minutes from
  the last one; a KEEP among the last 3 prevents it; a reason that does not
  count toward a pause does not trigger it; after 60 minutes it is no longer
  paused; one `rule_paused` event per pause.
- Loop: items of a paused rule stay queued while others run; all paused →
  waiting, then work resumes after the pause.
- Step 1 race: the item goes back to `queued`, no Tirion launch, no outcome.
- Existing tests still pass.

## Must not

No new dependencies, no `git commit`, no change to verdict rules except
adding `RULE_PAUSED`, no change to SonarQube settings.

## Done when

    PATH=/usr/bin:$PATH npm run build
    PATH=/usr/bin:$PATH npm run typecheck
    PATH=/usr/bin:$PATH npm run lint
    PATH=/usr/bin:$PATH npm test

all exit 0.

Stop and report if blocked. Do not work around a failing check.
