import type { Json, StepRow } from "../ledger/db.js";
import { asNumber, asRecord, asString } from "../crew/pure.js";
import { scrubText } from "./detail.js";

export const MAX_EVIDENCE_CHARS = 800;
export const MAX_ERROR_LINES = 5;
export const MAX_TEST_LINES = 15;
export const MAX_NEW_ISSUES = 5;

export interface IssueNote {
  rule: string;
  message: string;
  line: number | null;
}

/** Reason codes the fixer caused; the only ones that become lessons. */
export const LESSON_REASONS: readonly string[] = [
  "BUILD_FAIL",
  "LINT_FAIL",
  "TEST_FAIL",
  "NEW_SONAR_ISSUES",
  "GATE_FAILED",
  "TARGET_ISSUE_PRESENT",
  "DIFF_TOO_LARGE",
  "FILE_OUT_OF_SCOPE",
  "SUPPRESSION_ADDED",
];

const WORKTREE_PREFIX = /(?:\/[^\s/:'"()]+)*\/worktrees\/[^/\s]+\//g;

function shorten(line: string): string {
  return line.replace(WORKTREE_PREFIX, "").trim();
}

function stepResult(steps: readonly StepRow[], name: string): Record<string, Json> {
  return asRecord(steps.find((s) => s.step === name)?.result);
}

function outputOf(steps: readonly StepRow[], name: string): string {
  return asString(asRecord(stepResult(steps, "local_checks").output)[name]) ?? "";
}

function errorLines(text: string): string[] {
  return text
    .split("\n")
    .filter((l) => /Error|error|Unterminated/.test(l))
    .map(shorten)
    .filter((l) => l.length > 0)
    .slice(0, MAX_ERROR_LINES);
}

const STACK_LINE = /^\s*at\s/;
const TEST_SIGNAL = /failing|AssertionError|\+ expected|- actual|^\s*FAIL\b|expected|actual/;

function testLines(text: string): string[] {
  const all = text.split("\n");
  const start = all.findIndex((l) => /^\s*\d+ failing/.test(l));
  const pool = start >= 0 ? all.slice(start) : all.filter((l) => TEST_SIGNAL.test(l));
  return pool
    .filter((l) => l.trim().length > 0 && !STACK_LINE.test(l))
    .map(shorten)
    .slice(0, MAX_TEST_LINES);
}

/** The new issues stored by sonar_checked, or null when the step did not keep them. */
export function storedNewIssues(steps: readonly StepRow[]): IssueNote[] | null {
  const raw = stepResult(steps, "sonar_checked").newIssues;
  if (!Array.isArray(raw)) return null;
  return raw.map((entry) => {
    const r = asRecord(entry);
    return { rule: asString(r.rule) ?? "", message: asString(r.message) ?? "", line: asNumber(r.line) };
  });
}

function newIssueLines(steps: readonly StepRow[], fetched: readonly IssueNote[] | null): string[] {
  const issues = storedNewIssues(steps) ?? fetched;
  if (issues !== null && issues.length > 0) {
    return issues.slice(0, MAX_NEW_ISSUES).map((i) => `${i.rule}: ${i.message}`);
  }
  const count = asNumber(stepResult(steps, "sonar_checked").newSonarIssues);
  return [`SonarQube reported ${count ?? "some"} new issues in the changed code.`];
}

function suppressionLines(steps: readonly StepRow[]): string[] {
  const raw = stepResult(steps, "local_checks").suppressions;
  const found = Array.isArray(raw) ? raw.map((e) => asRecord(e)) : [];
  const lines = found.slice(0, MAX_NEW_ISSUES).map((s) => `${asString(s.file) ?? ""}:${asNumber(s.line) ?? 0} ${asString(s.text) ?? ""}`.trim());
  return ["Remove the suppression and fix the code instead of silencing the check.", ...lines];
}

function bodyOf(steps: readonly StepRow[], reasonCode: string, fetched: readonly IssueNote[] | null): string[] {
  switch (reasonCode) {
    case "BUILD_FAIL":
      return errorLines(outputOf(steps, "build"));
    case "LINT_FAIL":
      return errorLines(outputOf(steps, "lint"));
    case "TEST_FAIL":
      return testLines(outputOf(steps, "test"));
    case "SUPPRESSION_ADDED":
      return suppressionLines(steps);
    case "NEW_SONAR_ISSUES":
      return newIssueLines(steps, fetched);
    case "GATE_FAILED":
    case "TARGET_ISSUE_PRESENT":
      return [
        (asNumber(stepResult(steps, "sonar_checked").targetIssuesPresent) ?? 0) > 0 || reasonCode === "TARGET_ISSUE_PRESENT"
          ? "The original issue was still reported after the fix: the rewrite did not remove the problem SonarQube flagged."
          : "The quality gate failed on the pull request.",
      ];
    default:
      return [];
  }
}

/**
 * A short plain-text account of why one attempt failed, from the step results of that attempt.
 * `fetched` holds new issues looked up later for an old attempt that did not store them.
 */
export function failureEvidence(
  steps: readonly StepRow[],
  reasonCode: string,
  fetched: readonly IssueNote[] | null = null,
): string {
  const lines = bodyOf(steps, reasonCode, fetched);
  const text = scrubText(lines.length > 0 ? lines.join("\n") : reasonCode);
  return text.length <= MAX_EVIDENCE_CHARS ? text : text.slice(0, MAX_EVIDENCE_CHARS);
}
