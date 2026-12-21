import type { ReasonCode } from "./reasons.js";

export interface Checks {
  buildExit: number | null;
  testExit: number | null;
  lintExit: number | null;
  infraError: boolean;
  filesChanged: number;
  linesChanged: number;
  outOfScopeFiles: string[];
  suppressionsAdded?: number;
  newSonarIssues: number | null;
  gateStatus: "OK" | "ERROR" | null;
  targetIssuesPresent: number | null;
}

export interface Limits {
  maxFiles: number;
  maxLines: number;
}

export interface Decision {
  verdict: "KEEP" | "REJECT";
  reasonCode: ReasonCode | null;
}

const reject = (reasonCode: ReasonCode): Decision => ({ verdict: "REJECT", reasonCode });

export function decideVerdict(checks: Checks, limits: Limits): Decision {
  if (checks.infraError) return reject("INFRA_FAIL");
  if (checks.buildExit !== 0) return reject("BUILD_FAIL");
  if (checks.testExit !== 0) return reject("TEST_FAIL");
  if (checks.lintExit !== 0) return reject("LINT_FAIL");
  if (checks.filesChanged > limits.maxFiles || checks.linesChanged > limits.maxLines) {
    return reject("DIFF_TOO_LARGE");
  }
  if (checks.outOfScopeFiles.length > 0) return reject("FILE_OUT_OF_SCOPE");
  if ((checks.suppressionsAdded ?? 0) > 0) return reject("SUPPRESSION_ADDED");
  const { newSonarIssues, gateStatus, targetIssuesPresent } = checks;
  if (newSonarIssues === null || gateStatus === null || targetIssuesPresent === null) {
    return reject("SONAR_TIMEOUT");
  }
  if (newSonarIssues > 0) return reject("NEW_SONAR_ISSUES");
  if (gateStatus !== "OK") return reject("GATE_FAILED");
  if (targetIssuesPresent > 0) return reject("TARGET_ISSUE_PRESENT");
  return { verdict: "KEEP", reasonCode: null };
}
