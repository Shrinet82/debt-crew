# Brief 36b: finish brief 36 (adaptations)

Read `docs/tirion-sessions/36-adaptations.brief.md`. Its session lost the stream; its work is in the tree (`src/adapt/`, `src/cli/adapt-*.ts`, `src/dashboard/adapt-page.ts`, `test/adaptations.test.ts`, and edits to `db.ts`, `config.ts`, `night.ts`, `gate.ts`, the dashboard, the chat, and `test/fakes/crew-harness.ts`). Keep it and finish.

## State: 838 pass, 6 fail
1. `test/crew-chat.test.ts` › scripted conversation: the tool count. **You may bump the count** (`get_adaptations` was added).
2. `test/dashboard-redesign.test.ts` › "sidebar nav with all seven entries": **you may add the Self-improvement entry** to its list and count.
3. `test/repair-crew.test.ts`: three night-run repair tests.
4. `test/repair.test.ts` › "defaults to one round and allows 0 to 2".

**For 3 and 4, don't edit those tests.** Make the code satisfy them while keeping brief 36's design:
- The config default must still parse to what `repair.test.ts` expects. If it asserts the exact default object, make `requireAdoption` optional (absent means true) rather than adding a default key that changes the parsed shape.
- The night-run repair tests run the night with repair rounds through the test harness. The harness change (`requireAdoption: false` when `repairRounds` is given) is the intended way to keep the old behavior there. Find why they still fail (for example the harness path not reaching `night.ts`, or the effective rounds computed in the wrong place) and fix the code, or that one harness line, accordingly.

Then check that brief 36's tests are all present, and list every existing test file you changed.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.
