import { describe, expect, it } from "vitest";
import type { Json, StepRow } from "../src/ledger/db.js";
import { failureEvidence, MAX_EVIDENCE_CHARS } from "../src/memory/evidence.js";

const step = (name: string, result: Json): StepRow => ({
  itemId: "i", attempt: 1, step: name, status: "done", interruptedCount: 0, result, firstStartedUtc: null, finishedUtc: null,
});
const checks = (output: Record<string, string>): StepRow => step("local_checks", { ok: false, output });

const ROLLUP = [
  "> build",
  "> rollup -c",
  "src/odin.js → dist/odin.js...",
  "[!] Error [RollupError]: Unterminated regexp literal in /home/u/work/worktrees/abc123/src/odin.js (12:30)",
  "    at error (node_modules/rollup/dist/shared/rollup.js:1)",
].join("\n");

const MOCHA = [
  "  12 passing (1s)",
  "  1 failing",
  "",
  "  1) odin renders",
  "       keeps the markup:",
  "",
  "      AssertionError: expected '<p>a</p>' to equal '<p>b</p>'",
  "      + expected - actual",
  "",
  "      -<p>a</p>",
  "      +<p>b</p>",
  "      at Context.<anonymous> (test/odin.test.js:10:5)",
].join("\n");

describe("failureEvidence", () => {
  it("keeps error lines of a build tail and shortens worktree paths", () => {
    const text = failureEvidence([checks({ build: ROLLUP })], "BUILD_FAIL");
    expect(text).toContain("Error [RollupError]: Unterminated regexp literal in src/odin.js (12:30)");
    expect(text).not.toContain("worktrees");
    expect(text).not.toContain("> rollup");
  });
  it("limits build and lint lines to five", () => {
    const many = Array.from({ length: 9 }, (_, i) => `Error number ${i}`).join("\n");
    expect(failureEvidence([checks({ lint: many })], "LINT_FAIL").split("\n")).toHaveLength(5);
  });
  it("keeps failing test names and expected/actual lines, without stack frames", () => {
    const text = failureEvidence([checks({ test: MOCHA })], "TEST_FAIL");
    expect(text).toContain("1 failing");
    expect(text).toContain("1) odin renders");
    expect(text).toContain("AssertionError: expected");
    expect(text).toContain("+ expected - actual");
    expect(text).toContain("+<p>b</p>");
    expect(text).not.toContain("passing");
    expect(text).not.toContain("at Context");
  });
  it("reads vitest style failures that have no failing header", () => {
    const text = failureEvidence([checks({ test: "noise\n FAIL test/a.test.ts > renders\nAssertionError: expected 1 to be 2" })], "TEST_FAIL");
    expect(text).toContain("FAIL test/a.test.ts > renders");
    expect(text).not.toContain("noise");
  });
  it("lists new issues from the step, at most five", () => {
    const newIssues = Array.from({ length: 7 }, (_, i) => ({ rule: `S${i}`, message: `m${i}`, line: i }));
    const text = failureEvidence([step("sonar_checked", { newSonarIssues: 7, newIssues })], "NEW_SONAR_ISSUES");
    expect(text.split("\n")).toEqual(["S0: m0", "S1: m1", "S2: m2", "S3: m3", "S4: m4"]);
  });
  it("uses fetched issues, else the count sentence", () => {
    const sonar = step("sonar_checked", { newSonarIssues: 2 });
    expect(failureEvidence([sonar], "NEW_SONAR_ISSUES", [{ rule: "S9", message: "bad", line: null }])).toBe("S9: bad");
    expect(failureEvidence([sonar], "NEW_SONAR_ISSUES")).toBe("SonarQube reported 2 new issues in the changed code.");
    expect(failureEvidence([sonar], "NEW_SONAR_ISSUES", [])).toBe("SonarQube reported 2 new issues in the changed code.");
  });
  it("explains gate failures and a remaining target issue", () => {
    const still = "The original issue was still reported after the fix: the rewrite did not remove the problem SonarQube flagged.";
    expect(failureEvidence([step("sonar_checked", { targetIssuesPresent: 1 })], "GATE_FAILED")).toBe(still);
    expect(failureEvidence([step("sonar_checked", { targetIssuesPresent: 0 })], "GATE_FAILED")).toBe("The quality gate failed on the pull request.");
    expect(failureEvidence([step("sonar_checked", { targetIssuesPresent: 1 })], "TARGET_ISSUE_PRESENT")).toBe(still);
    expect(failureEvidence([], "TARGET_ISSUE_PRESENT")).toBe(still);
  });
  it("falls back to the reason code", () => {
    expect(failureEvidence([], "DIFF_TOO_LARGE")).toBe("DIFF_TOO_LARGE");
    expect(failureEvidence([checks({ build: "nothing useful" })], "BUILD_FAIL")).toBe("BUILD_FAIL");
  });
  it("caps the length and scrubs tokens", () => {
    const long = Array.from({ length: 5 }, () => `Error ${"x".repeat(400)}`).join("\n");
    expect(failureEvidence([checks({ build: long })], "BUILD_FAIL").length).toBeLessThanOrEqual(MAX_EVIDENCE_CHARS);
    const text = failureEvidence([checks({ build: "Error: clone https://user:pw@host/x ghp_abcdef123456" })], "BUILD_FAIL");
    expect(text).not.toContain("ghp_abcdef123456");
    expect(text).not.toContain("user:pw");
  });
});
