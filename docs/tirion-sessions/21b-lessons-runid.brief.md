# Brief 21b: keep lesson events out of night runs

Goal: `lessons:distill` must not record its events under a night run id.

Context: src/cli/lessons-distill.ts passes `runId: defaultRunId()`, which is `night-<run date>`. Run before noon, that is the id of the night run that just ended, so its events would be mixed into that night's exported log.

Change: give each distill call its own run id `lessons-<UTC timestamp, digits only>` (for example `lessons-20261219T060000Z`). If events need a matching row in `runs`, create it the way other run kinds do, or record with runId null if the schema allows it; pick whichever is safe with the existing run export and report code (night and test run exports must not change). Add a test that the id is not a night- id.

Scope: src/cli/lessons-distill.ts, src/memory/ or src/ledger/ only if needed, test/. Do not change other behaviour.

Done when: `npm run build && npm run typecheck && npm run lint && npm test` all exit 0.

Stop and report if blocked.
