export interface ReasonInfo {
  retryable: boolean;
  countsTowardPause: boolean;
  sentence: string;
}

export const REASONS = {
  BUILD_FAIL: { retryable: true, countsTowardPause: true, sentence: "The project did not build after the change." },
  TEST_FAIL: { retryable: true, countsTowardPause: true, sentence: "Tests failed after the change." },
  LINT_FAIL: { retryable: true, countsTowardPause: true, sentence: "Lint failed after the change." },
  DIFF_TOO_LARGE: { retryable: true, countsTowardPause: true, sentence: "The change touched more files or lines than allowed." },
  FILE_OUT_OF_SCOPE: { retryable: true, countsTowardPause: true, sentence: "The change touched files outside the allowed scope." },
  SUPPRESSION_ADDED: { retryable: true, countsTowardPause: true, sentence: "The change added or widened a lint, type or Sonar suppression instead of fixing the code." },
  NEW_SONAR_ISSUES: { retryable: true, countsTowardPause: true, sentence: "The change introduced new SonarQube issues." },
  GATE_FAILED: { retryable: true, countsTowardPause: true, sentence: "The SonarQube quality gate failed." },
  TARGET_ISSUE_PRESENT: { retryable: true, countsTowardPause: true, sentence: "The targeted SonarQube issue is still present." },
  TIRION_NO_CHANGE: { retryable: false, countsTowardPause: true, sentence: "The fixer finished without changing anything." },
  NEEDS_PERMISSION: { retryable: false, countsTowardPause: true, sentence: "The fixer needed a permission it was not given." },
  TIRION_TIMEOUT: { retryable: false, countsTowardPause: true, sentence: "The fixer ran out of time." },
  TIRION_FAILED: { retryable: false, countsTowardPause: false, sentence: "The fixer failed." },
  FIXER_MISCONFIGURED: { retryable: false, countsTowardPause: false, sentence: "The fixer is misconfigured." },
  BRANCH_DIVERGED: { retryable: false, countsTowardPause: false, sentence: "The branch diverged from its expected state." },
  SONAR_TIMEOUT: { retryable: false, countsTowardPause: false, sentence: "SonarQube did not report results in time." },
  GITHUB_UNAVAILABLE: { retryable: false, countsTowardPause: false, sentence: "GitHub was unavailable." },
  INFRA_FAIL: { retryable: false, countsTowardPause: false, sentence: "An infrastructure error stopped the attempt." },
  BUDGET_SPENT: { retryable: false, countsTowardPause: false, sentence: "The night's fixer budget was used up." },
  WINDOW_END: { retryable: false, countsTowardPause: false, sentence: "The overnight window ended." },
  RULE_PAUSED: { retryable: false, countsTowardPause: false, sentence: "The rule was paused after repeated failures." },
  CRASH_LOOP: { retryable: false, countsTowardPause: false, sentence: "The crew stopped after repeated crashes." },
  CONFIG_ERROR: { retryable: false, countsTowardPause: false, sentence: "The configuration is invalid." },
} as const satisfies Record<string, ReasonInfo>;

export type ReasonCode = keyof typeof REASONS;

export const KEEP = "KEEP" as const;
