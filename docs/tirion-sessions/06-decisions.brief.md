# Brief 06: reason codes, verdict, Tirion exit mapping, debt scout, fixer prompt

## Goal

Add the crew's pure decision code: the single list of reason codes, the keep
or reject decision, the mapping of Tirion's exit to a reason, the debt scout
that turns SonarQube issues into work items, and the fixer prompt builder.
All pure functions with table tests.

## Context

Read `AGENTS.md` first. Issue shape comes from `src/clients/sonar.ts`
(`{ key, rule, severity, type, component, file, line, message }`); if that
file does not exist yet, define the same shape in `src/types.ts` and use it.

## Scope: files to create

1. `src/reasons.ts`: one exported table, every code with `retryable`,
   `countsTowardPause` and a fixed English sentence for the morning report:

   | Code | retryable | countsTowardPause |
   | --- | --- | --- |
   | `BUILD_FAIL`, `TEST_FAIL`, `LINT_FAIL` | yes | yes |
   | `DIFF_TOO_LARGE`, `FILE_OUT_OF_SCOPE` | yes | yes |
   | `NEW_SONAR_ISSUES`, `GATE_FAILED`, `TARGET_ISSUE_PRESENT` | yes | yes |
   | `TIRION_NO_CHANGE`, `NEEDS_PERMISSION`, `TIRION_TIMEOUT` | no | yes |
   | `TIRION_FAILED`, `FIXER_MISCONFIGURED`, `BRANCH_DIVERGED` | no | no |
   | `SONAR_TIMEOUT`, `GITHUB_UNAVAILABLE`, `INFRA_FAIL` | no | no |
   | `WINDOW_END`, `CRASH_LOOP`, `CONFIG_ERROR` | no | no |

   Plus `KEEP` as the verdict for success (not a reason code).
2. `src/verdict.ts`: `decideVerdict(checks): { verdict: 'KEEP' | 'REJECT',
   reasonCode: ReasonCode | null }`. `Checks` is `{ buildExit, testExit,
   lintExit (number|null), infraError (boolean), filesChanged, linesChanged
   (number), outOfScopeFiles (string[]), newSonarIssues (number|null),
   gateStatus ('OK'|'ERROR'|null), targetIssuesPresent (number|null) }` plus
   limits `{ maxFiles, maxLines }`. First failing rule wins, in this order:
   1. `infraError` → `INFRA_FAIL`;
   2. build, test, lint exit not 0 → `BUILD_FAIL`, `TEST_FAIL`, `LINT_FAIL`
      (null means "did not run", which is a failure of that kind);
   3. `filesChanged > maxFiles` or `linesChanged > maxLines` →
      `DIFF_TOO_LARGE`; any `outOfScopeFiles` → `FILE_OUT_OF_SCOPE`;
   4. any of `newSonarIssues`, `gateStatus`, `targetIssuesPresent` null →
      `SONAR_TIMEOUT`;
   5. `newSonarIssues > 0` → `NEW_SONAR_ISSUES`;
   6. `gateStatus !== 'OK'` → `GATE_FAILED`;
   7. `targetIssuesPresent > 0` → `TARGET_ISSUE_PRESENT`;
   otherwise KEEP.
3. `src/classify-tirion.ts`: `classifyTirion({ exitCode, signal, elapsedMs,
   timeoutSeconds, classification, hasDiff })` →
   `{ kind: 'continue' } | { kind: 'retry_once' } | { kind: 'end', reasonCode }
   | { kind: 'misconfigured' }`:
   - elapsed ≥ timeout (whatever the exit code) → end `TIRION_TIMEOUT`;
   - exit 0 and a diff → continue; exit 0 and no diff → end
     `TIRION_NO_CHANGE`;
   - classification `permission_fail` → end `NEEDS_PERMISSION`;
   - exit 75 → `retry_once` (the caller retries once after 2 minutes, then
     ends with `TIRION_FAILED`);
   - exit 2, 3, 126, 127 → `misconfigured`;
   - exit 1, exit 137, any other code, or a signal → end `TIRION_FAILED`.
4. `src/scouts/debt.ts`: `planItems(issues, { types, severities,
   excludeGlobs, maxIssuesPerItem, knownItemIds, pausedRules })` → items.
   - Keep only the given types and severities.
   - Drop files matching any `excludeGlobs` entry, and always drop test
     files (`test/`, `tests/`, `__tests__/`, `*.test.*`, `*.spec.*`),
     `dist/`, generated code (`*.min.js`, `generated/`) and lockfiles. Write
     a tiny glob matcher for `**`, `*` and literal paths (no new dependency).
   - Drop rules in `pausedRules`.
   - Group by rule and file; one item holds up to `maxIssuesPerItem` issues
     (lowest line numbers first; the rest wait).
   - Item id: the first 10 hex characters of
     `sha1("sonar:<rule>:<file>")`. Skip ids in `knownItemIds`.
   - Order: severity CRITICAL, MAJOR, MINOR, then file path, then rule.
5. `src/agents/fixer-prompt.ts`: `buildFixerPrompt({ item, issues,
   fileExcerpt, ruleName, limits, ruleRecord?, examples? , retry? })` →
   Markdown string. It states: the rule key and name; each issue line and
   message; a numbered excerpt of the file around the issues (the caller
   passes it); the hard limits in plain words (change only this file and
   `*.test.*` files next to it; at most 3 files and 80 changed lines; do not
   run commands; do not commit; if a safe fix is not possible, change
   nothing and say why). Optional sections, only when given: the rule's
   track record, past examples (each marked merged or rejected, with its
   diff), and for a retry the failure text and the previous diff (each cut to
   3,000 characters).
6. Tests: `test/verdict.test.ts` (one case per code `decideVerdict` returns,
   plus KEEP), `test/classify-tirion.test.ts` (table), `test/scout.test.ts`
   (one case per exclusion, grouping cap, id stability, ordering, known ids,
   paused rules), `test/fixer-prompt.test.ts` (required parts present;
   optional parts only when given; truncation), `test/reasons.test.ts`
   (every code has a sentence; flags as in the table).

## Must not

No new dependencies, no I/O in these modules, no `git commit`.

## Done when

    PATH=/usr/bin:$PATH npm run build
    PATH=/usr/bin:$PATH npm run typecheck
    PATH=/usr/bin:$PATH npm run lint
    PATH=/usr/bin:$PATH npm test

all exit 0. Report coverage for the five new files.
