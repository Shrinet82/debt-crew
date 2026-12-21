# Brief 38b: finish brief 38

Read `docs/tirion-sessions/38-requeue-rejected.brief.md`. Its session lost the stream; its work is in the tree: keep it.

## State
Build, typecheck and lint pass; 866 of 867 tests pass. The one failure is `test/dashboard-reports.test.ts` › "downloads csv with one row per item", which asserts the exact CSV header. Brief 38 adds a `retry of` column, so **you may update that one expected header string** to the new header. Change nothing else in that test. Then check that brief 38's tests are all in `test/requeue.test.ts`, and list the existing test you changed.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.
