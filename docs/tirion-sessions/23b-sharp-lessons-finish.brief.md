# Brief 23b: finish brief 23 (sharper lessons)

Goal: finish the work of docs/tirion-sessions/23-sharp-lessons.brief.md, which is partly done and uncommitted in the working tree.

Context:
- Read the brief 23 file first, then `git diff` and the new files src/memory/evidence.ts, src/cli/lessons-retire.ts, test/evidence.test.ts. A previous session wrote them and was cut off by a network drop while writing tests.
- Build, typecheck and lint pass now. 3 tests fail:
  - test/bench.test.ts "runs both arms, closes and deletes every copy, and keeps copies out of memory"
  - test/bench.test.ts "continues after a crash without repeating finished steps"
  - test/hard-bench.test.ts "runs only the set's items, stores set and lessons mode, and overrides lessons for the run" (expects lessonsShown { b: ["L1"] }, gets { b: [] }).
- Rules to keep: bench copies must stay out of the retrieval examples memory (`listMemoryOutcomes` and `retrieveExamples` behave as before). Only the lesson distiller reads bench-copy failures. Lessons without `match_text` are never shown, so a test that inserts a lesson to be shown must now give it a `match_text` that matches the item. Change a test you did not write only when it relies on behaviour brief 23 replaces, and keep its intent.

Steps:
1. Find why each failing test fails. Fix the code if the code is wrong; update the test only under the rule above.
2. Check every item of brief 23 against the code and the tests (points 1 to 6) and add whatever is missing, especially the tests listed in its point 6.

Done when: `npm run build && npm run typecheck && npm run lint && npm test` all exit 0.

Stop and report if blocked. Do not work around a failing check.
