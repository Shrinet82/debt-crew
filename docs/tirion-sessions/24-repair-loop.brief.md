# Brief 24: repair loop (one more try with the exact failure)

Goal: when a fix fails a check the fixer caused, give the fixer the exact failure and its own failed diff, and let it repair the fix once, on top of the failed commit, before the item is closed out.

Why: on the hard benchmark set most failures are small, fixable slips, for example a regex literal that lost its closing `/` (build: "Unterminated regexp literal"), a dropped `\b` (a markup test fails), or a rewrite SonarQube still flags. The fixer never sees these errors today.

Context:
- Read src/crew/attempt.ts, src/crew/steps.ts, src/crew/closeout.ts, src/night.ts, src/bench/bench.ts, src/bench/report.ts, src/agents/fixer-prompt.ts (note the unused `retry?: { failure, previousDiff }` input), src/memory/evidence.ts (`failureEvidence`, `LESSON_REASONS`), src/ledger/db.ts, src/config.ts, debt-crew.config.example.json, src/report/ (morning report).
- Today every item runs exactly one attempt (attempt 1), then `closeout` (attempt 0). Steps are durable and replayable from the ledger: a crash restart must never repeat a finished step or launch the fixer twice for the same step.
- Never force push. Never merge. Never push to the target fork's main.

Changes:
1. Config `repair.maxRounds` (integer 0 to 2, default 1). 0 means today's behaviour exactly.
2. Repairable reasons: BUILD_FAIL, LINT_FAIL, TEST_FAIL, NEW_SONAR_ISSUES, GATE_FAILED, TARGET_ISSUE_PRESENT. Not repairable: everything else (no change, timeouts, infra, budget, window end, diff too large, out-of-scope files).
3. A repair round is the next attempt of the same item (attempt 2, then 3), run through the same attempt steps, with these differences:
   - worktree: starts from the previous attempt's fix commit (its `fixed` sha), not from the base sha. Same branch as attempt 1.
   - fixed: the fixer prompt is the normal prompt (same memory step result as attempt 1, so no new retrieval and no change to which lessons are shown) plus the `retry` section: the failure evidence from `failureEvidence` for the previous attempt (include the new SonarQube issue messages when stored), and the changed lines of the previous diff. Word the section so the fixer edits its previous change to fix the failure, keeping the original goal (remove the flagged issue without changing what the code matches). The fixer commits on top; diff limits (files, lines) are measured against the base sha.
   - pushed: pushes the new commit to the same branch (fast-forward only).
   - pr_opened: reuses the PR attempt 1 opened, if any; opens one only if none exists.
   - sonar_checked: waits for the analysis of the new commit sha on that PR, as today.
   - verdict and outcome: written for that attempt as today.
4. Decision to repair: after an attempt's verdict is REJECT with a repairable reason, if rounds used < `repair.maxRounds`, the attempt cutoff of the night window has not passed, and the fixer budget allows, run the next attempt. Otherwise go to closeout. The decision must come from ledger state alone, so a restart after a crash resumes correctly (for example, if attempt 1 has a verdict and attempt 2 has no steps, start attempt 2; if attempt 2 is half done, replay it). Record a `repair_started` event with item, attempt and the previous reason code.
5. Final result of an item = the verdict of its last attempt. Use that everywhere a single result per item is read: closeout (keep or close the PR), the morning report, run summaries, bench pairs and bench reports. Memory and lessons keep reading every (item, attempt) outcome as today, so failed first attempts still teach lessons.
6. Bench: `bench --repair on|off` overrides `repair.maxRounds` for both arms of that run (on = 1, off = 0; default: config). Store it in the `bench_config` event and show "Repair:" in the bench report, plus, per item, how many attempts each arm used.
7. Morning report and run summary: count repaired items (kept after a repair round) separately, and list per-attempt reasons.
8. Tests (fakes, no network): repair after BUILD_FAIL that then passes (worktree starts at the failed sha, prompt contains the evidence and previous diff, same branch and PR, final result KEEP); no repair for TIRION_NO_CHANGE or WINDOW_END; maxRounds 0 keeps today's behaviour; maxRounds 2 stops after two repairs; crash between attempt 1 verdict and attempt 2 resumes without relaunching attempt 1's fixer; closeout uses the last attempt; bench pairs and report use the last attempt; `--repair off` gives one attempt per arm.

Scope: src/, test/, debt-crew.config.example.json, package.json scripts. Do not change bench-stats thresholds, the lessons gate, CI, sonar settings, or the fixer prompt outside the retry section. Change a test you did not write only where it checks behaviour this brief replaces, keeping its intent.

Done when: `npm run build && npm run typecheck && npm run lint && npm test` all exit 0.

Stop and report if blocked. Do not work around a failing check.
