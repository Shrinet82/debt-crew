# Brief 19: fix the SonarQube issues on the stage-c PR

Goal: make the SonarQube Cloud quality gate pass on PR 3 by fixing 3 new issues in the code, not by hiding them.

Context (from the SonarQube API for PR 3):
1. typescript:S8786 (super-linear regex backtracking), src/agents/dispatcher.ts:94, in `stripFence`: `/^```(?:json)?\s*([\s\S]*?)\s*```$/`. Replace the regex with plain string logic (trim, startsWith/endsWith, slice) or a regex with no overlapping quantifiers.
2. typescript:S4036 (PATH lookup), src/agents/dispatcher.ts:134, `execFile("git", ...)`. Use `GIT_BIN` from src/system-bins.ts, as the rest of the code does.
3. typescript:S2871 (sort without compare), src/memory/retrieve.ts:75, `[...byId.keys()].sort()`. Pass a compare function. Keep the order byte-stable (the snapshot hash depends on it): use `(a, b) => (a < b ? -1 : a > b ? 1 : 0)`, not localeCompare.
- Brief 09b fixed the same kinds of issues earlier; follow the same style.

Scope: those two files, plus tests for stripFence if none exist. No NOSONAR, no sonar config change, no test weakened.

Done when: `npm run build && npm run typecheck && npm run lint && npm test` all exit 0.

Stop and report if blocked.
