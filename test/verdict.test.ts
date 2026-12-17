import { describe, expect, it } from "vitest";
import { decideVerdict, type Checks } from "../src/verdict.js";

const limits = { maxFiles: 3, maxLines: 80 };
const ok: Checks = {
  buildExit: 0, testExit: 0, lintExit: 0, infraError: false, filesChanged: 1, linesChanged: 10,
  outOfScopeFiles: [], newSonarIssues: 0, gateStatus: "OK", targetIssuesPresent: 0,
};
const run = (o: Partial<Checks>) => decideVerdict({ ...ok, ...o }, limits);

describe("decideVerdict", () => {
  const cases: [string, Partial<Checks>, string][] = [
    ["infra", { infraError: true, buildExit: 1 }, "INFRA_FAIL"],
    ["build", { buildExit: 1, testExit: 1 }, "BUILD_FAIL"],
    ["build null", { buildExit: null }, "BUILD_FAIL"],
    ["test", { testExit: 1 }, "TEST_FAIL"],
    ["test null", { testExit: null }, "TEST_FAIL"],
    ["lint", { lintExit: 2 }, "LINT_FAIL"],
    ["lint null", { lintExit: null }, "LINT_FAIL"],
    ["files", { filesChanged: 4 }, "DIFF_TOO_LARGE"],
    ["lines", { linesChanged: 81 }, "DIFF_TOO_LARGE"],
    ["scope", { outOfScopeFiles: ["a.ts"] }, "FILE_OUT_OF_SCOPE"],
    ["new null", { newSonarIssues: null }, "SONAR_TIMEOUT"],
    ["gate null", { gateStatus: null }, "SONAR_TIMEOUT"],
    ["target null", { targetIssuesPresent: null }, "SONAR_TIMEOUT"],
    ["new", { newSonarIssues: 1, gateStatus: "ERROR" }, "NEW_SONAR_ISSUES"],
    ["gate", { gateStatus: "ERROR", targetIssuesPresent: 1 }, "GATE_FAILED"],
    ["target", { targetIssuesPresent: 1 }, "TARGET_ISSUE_PRESENT"],
  ];
  for (const [name, o, code] of cases) {
    it(name, () => expect(run(o)).toEqual({ verdict: "REJECT", reasonCode: code }));
  }
  it("keeps at the limits", () => {
    expect(run({ filesChanged: 3, linesChanged: 80 })).toEqual({ verdict: "KEEP", reasonCode: null });
  });
});
