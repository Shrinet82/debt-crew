# Brief 23: sharper lessons from concrete failure evidence

Goal: make each lesson say exactly what broke and why, learned from one failed attempt, and show the fixer only the lessons whose failed code looks like the code it is fixing.

Context:
- Read src/memory/lessons.ts, src/memory/lessons-model.ts, src/cli/lessons-distill.ts, src/memory/stored.ts, src/memory/retrieve.ts, src/memory/detail.ts, src/crew/steps.ts (local_checks and sonar_checked), src/clients/sonar.ts, src/ledger/db.ts, src/ledger/schema.sql, test/lessons.test.ts.
- Today the distiller groups rejections by (rule, reason) and sees only the diff and the reason code. `outcomes.detail_error` is empty for every rejection: it only records errors from reading the diff. So the 4 lessons we have are vague ("Do not use nested lookaheads; instead simplify") and one of them pushed the fixer into rewrites that SonarQube flagged.
- The real evidence is already in the ledger, in the `steps` table rows of the failed attempt:
  - `local_checks` result: `reasonCode`, `buildExit`, `testExit`, `lintExit`, and `output.build`, `output.test`, `output.lint` (tails of the command output). A BUILD_FAIL tail contains lines like `Error [RollupError]: Unterminated regexp literal in .../odin.js`. A TEST_FAIL tail contains the failing test names and the expected/actual markup.
  - `sonar_checked` result: `newSonarIssues` (count), `targetIssuesPresent` (count of the original flagged issues still reported), `gateStatus`. It does not store the messages of the new issues.
  - `pr_opened` result: `number` (the fork PR number). `sonar.pullRequestNewIssues(projectKey, prNumber)` returns the open issues of that PR analysis; SonarQube Cloud keeps PR analyses for a while, so this still works for recent PRs.
- Bench copies (items with `bench_of` set) fail too, and their failures are just as real. Today `listMemoryOutcomes` leaves them out.

Changes:
1. Evidence. New pure function `failureEvidence(steps, reasonCode)` in a new file src/memory/evidence.ts that turns the failed attempt's step results into a short plain-text summary, at most 800 characters:
   - BUILD_FAIL / LINT_FAIL: the lines of the tail that contain `Error`, `error`, `SyntaxError` or `Unterminated`, worktree paths shortened to the path inside the repo, at most 5 lines.
   - TEST_FAIL: the failing test names and the first expected/actual lines (mocha style: the lines after `failing`, `AssertionError`, `+ expected`, `- actual`), at most 15 lines.
   - NEW_SONAR_ISSUES: the rule and message of each new issue that is not one of the item's original issues (see 2), at most 5; if none are known, the sentence "SonarQube reported N new issues in the changed code."
   - GATE_FAILED with `targetIssuesPresent > 0`: "The original issue was still reported after the fix: the rewrite did not remove the problem SonarQube flagged." With `targetIssuesPresent = 0`: "The quality gate failed on the pull request."
   - Anything else: the reason code alone.
   Scrub secrets with the existing `scrubError`/`redact` helpers.
2. Keep the new issue messages from now on. In sonar_checked, also store `newIssues: [{rule, message, line}]` (the issues that are not target issues, at most 10) in the step result. In distill, for an old NEW_SONAR_ISSUES failure without `newIssues`, fetch them once with `pullRequestNewIssues` using the stored PR number; if the call fails, fall back to the count sentence. Distill must work with no SonarQube token (tests use a fake).
3. One lesson per failed attempt, not per group. Distill reads every REJECT outcome (live items and bench copies) whose reason is one the fixer caused: BUILD_FAIL, LINT_FAIL, TEST_FAIL, NEW_SONAR_ISSUES, GATE_FAILED, TARGET_ISSUE_PRESENT, DIFF_TOO_LARGE, FILE_OUT_OF_SCOPE. All other reasons (infrastructure, timeouts, no change) are skipped. TARGET_ISSUE_PRESENT gets the same evidence sentence as GATE_FAILED with target issues present. For each one:
   - source item id = the item's `bench_of` if set, else the item id; lesson id = hash of (rule, reason, outcome item id, attempt), so the same failure is never distilled twice.
   - the prompt shows: rule, the flagged issue messages, the original flagged code (`context`), the changed lines of the failed diff, and the evidence from 1. Ask for one lesson of at most 2 sentences: "Do not <the specific construct or change that was made, quoting the regex fragment if short>, because <what broke, from the evidence>; instead <a concrete alternative that keeps the same matches>." It must name the construct (for example `(?!\s)` inside a regex literal, or dropping `\b`), not give general advice.
   - store the lesson with a new column `match_text`: the flagged code context plus the removed and added lines of the failed diff, used for matching in 4. Add the column with the existing migration style (ALTER TABLE ADD COLUMN when missing).
   - update `INSTRUCTIONS` in lessons-model.ts to match the new form.
4. Relevance-ranked selection. `selectLessons` keeps its filters (rule, status by mode, leave-one-out on item id and bench_of) and then ranks the remaining lessons by BM25 similarity between the item's query text (rule, issue messages, file, flagged code context, built the same way as `retrieveExamples` builds its query) and each lesson's `match_text`, using the same `createBm25Index` from omega-memory. Show at most 3 lessons, only those scoring at least half of the best score, best first. Lessons with no `match_text` (the old grouped ones) are never shown. Record each shown lesson's score in the memory step result next to its id.
5. `lessons:retire <id...> --note <text>` CLI (npm script): sets the status to retired with the note and a `lesson_retired` event. It never deletes rows.
6. Tests: evidence for each reason code from realistic tails (include a RollupError build tail and a mocha failing-test tail), new-issue capture in sonar_checked, the old-PR fetch with a fake client and its fallback, bench-copy failures distilled with the original id as source, no double distill, leave-one-out still holds, ranking picks the matching lesson and drops the weak one, old lessons without match_text never shown, retire CLI.

Scope: src/, test/, package.json scripts. Do not change the fixer prompt text outside the lessons section, bench-stats thresholds, the gate rules from brief 22, CI, sonar settings, or any test you did not write, except where a test checks the old grouping or prompt text you are replacing.

Done when: `npm run build && npm run typecheck && npm run lint && npm test` all exit 0.

Stop and report if blocked. Do not work around a failing check.
