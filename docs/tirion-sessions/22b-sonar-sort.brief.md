# Brief 22b: fix the SonarQube gate on the lessons PR

Goal: the SonarQube Cloud quality gate on PR #5 fails on two issues; fix the code so it passes.

Issues (rule typescript:S2871, "Provide a compare function that depends on String.localeCompare, to reliably sort elements alphabetically"):
- src/memory/lessons.ts line 70 (`sourceIdsOf`, `.sort()` with no compare function)
- src/memory/lessons.ts line 74 (`lessonId`, `.sort()` with no compare function)

Change: give both sorts an explicit compare function. Lesson ids must stay the same for the same inputs, so keep a plain code-unit order: use `(a, b) => (a < b ? -1 : a > b ? 1 : 0)` as src/memory/retrieve.ts does, which SonarQube accepted before. Keep existing tests passing; add a test that `lessonId` is the same whatever the order of the source ids.

Scope: src/memory/lessons.ts, test/lessons.test.ts. Do not add NOSONAR or change sonar settings.

Done when: `npm run build && npm run typecheck && npm run lint && npm test` all exit 0.

Stop and report if blocked.
