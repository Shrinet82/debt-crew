# Brief 35: reject fixes that silence checks instead of fixing code

## Goal
The gatekeeper rejects a fix whose diff **adds** a suppression of a lint, type or Sonar check. The crew must fix code, not hide findings. (This is also a hackathon rule: the SonarQube gate is never weakened, and NOSONAR is not allowed.)

## Context
- Verdict logic: `src/verdict.ts` (`DIFF_TOO_LARGE`, `FILE_OUT_OF_SCOPE` checks around lines 30–40). Reasons: `src/reasons.ts`.
- The local checks step records `filesChanged` / `linesChanged` / `outOfScopeFiles` (`src/crew/steps.ts` or nearby). Add the new check where the diff is already available.
- Real example from the ledger: a kept fix changed `// eslint-disable-next-line no-control-regex` to `// eslint-disable-next-line no-control-regex, no-useless-escape`, which **widens** a suppression.

## What to build
1. **`src/crew/suppressions.ts`:** `addedSuppressions(diff: string): { file, line, text, kind }[]`.
   - It looks only at **added** (`+`) lines and catches, case-insensitive:
     - `eslint-disable` (all forms, including `-next-line` and `-line`, and the block form);
     - `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`;
     - `NOSONAR`;
     - `istanbul ignore`, `c8 ignore`;
     - `jshint ignore`, `prettier-ignore`.
   - **A widened suppression counts:** a `-` line with an eslint-disable list and a matching `+` line that has more rules.
   - A suppression that is only moved or kept unchanged (the same text removed and added) does **not** count.
   - A removed suppression is fine, and even good.
2. **A new reason `SUPPRESSION_ADDED`** in `src/reasons.ts`: retryable, counts toward pause, sentence "The change added or widened a lint, type or Sonar suppression instead of fixing the code."
   - Add it to `REPAIRABLE_REASONS` (`src/crew/repair.ts`), so a repair round gets "remove the suppression and fix the code" evidence.
   - Add it to the lesson reasons whitelist (`LESSON_REASONS`).
3. **Verdict:** reject with `SUPPRESSION_ADDED` before the Sonar step (it's cheap and local). Record the found suppressions in the step result as evidence (`suppressions: [...]`), so `failureEvidence` (`src/memory/evidence.ts`) shows them to the repair round and the lesson distiller.
4. **Fixer prompt** (`src/agents/fixer-prompt.ts`): one line saying never to add or widen `eslint-disable`, `@ts-ignore`, `NOSONAR` or similar; fix the code.
5. **Dashboard:** the new reason gets a readable label wherever reasons show. No other dashboard change.

## Scope
`src/crew/*`, `src/reasons.ts`, `src/verdict.ts`, `src/memory/evidence.ts`, `src/agents/fixer-prompt.ts`, `src/dashboard/*` (the label only), and new tests.
- Don't edit existing tests. If one lists all reasons or all repairable reasons exactly, you may add the new one to that list only, and say which.
- No new dependencies. No NOSONAR.

## Tests
- Each suppression form is caught on an added line.
- The real widened eslint-disable example from Context is caught.
- A moved or unchanged suppression is not caught; a removed one is not caught.
- The verdict is `SUPPRESSION_ADDED` before Sonar runs (the Sonar client is not called).
- A repair round gets the suppression evidence.
- The fixer prompt contains the new line.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.
