import { describe, expect, it } from "vitest";
import { buildFixerPrompt } from "../src/agents/fixer-prompt.js";
import { isRepairable } from "../src/crew/repair.js";
import { addedSuppressions } from "../src/crew/suppressions.js";
import type { Json, StepRow } from "../src/ledger/db.js";
import { failureEvidence, LESSON_REASONS } from "../src/memory/evidence.js";
import { REASONS } from "../src/reasons.js";
import { decideVerdict, type Checks } from "../src/verdict.js";

const diffOf = (removed: string[], added: string[]): string =>
  [
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,3 +1,3 @@",
    " const x = 1;",
    ...removed.map((l) => `-${l}`),
    ...added.map((l) => `+${l}`),
    " const y = 2;",
    "",
  ].join("\n");

describe("addedSuppressions", () => {
  const forms: [string, string][] = [
    ["// eslint-disable-next-line no-console", "eslint-disable-next-line"],
    ["foo(); // eslint-disable-line no-console", "eslint-disable-line"],
    ["/* eslint-disable no-console */", "eslint-disable"],
    ["// @ts-ignore", "@ts-ignore"],
    ["// @ts-expect-error because", "@ts-expect-error"],
    ["// @ts-nocheck", "@ts-nocheck"],
    ["foo(); // NOSONAR", "nosonar"],
    ["/* istanbul ignore next */", "istanbul-ignore"],
    ["/* c8 ignore next */", "c8-ignore"],
    ["// jshint ignore:line", "jshint-ignore"],
    ["// prettier-ignore", "prettier-ignore"],
    ["// nosonar", "nosonar"],
  ];
  for (const [line, kind] of forms) {
    it(`catches ${kind}: ${line}`, () => {
      const found = addedSuppressions(diffOf([], [line]));
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ file: "src/a.ts", line: 2, kind });
    });
  }

  it("catches a widened eslint-disable", () => {
    const found = addedSuppressions(
      diffOf(
        ["// eslint-disable-next-line no-control-regex"],
        ["// eslint-disable-next-line no-control-regex, no-useless-escape"],
      ),
    );
    expect(found).toHaveLength(1);
    expect(found[0]?.text).toContain("no-useless-escape");
  });

  it("ignores an unchanged or moved suppression", () => {
    expect(addedSuppressions(diffOf(["// eslint-disable-next-line no-console"], ["// eslint-disable-next-line no-console"]))).toEqual([]);
    expect(addedSuppressions(diffOf(["x(); // NOSONAR"], ["y(); // NOSONAR"]))).toEqual([]);
  });

  it("ignores removed and narrowed suppressions", () => {
    expect(addedSuppressions(diffOf(["// @ts-ignore"], []))).toEqual([]);
    expect(addedSuppressions(diffOf(["// eslint-disable-next-line a, b"], ["// eslint-disable-next-line a"]))).toEqual([]);
  });

  it("ignores suppressions in context lines", () => {
    expect(addedSuppressions("+++ b/a.ts\n@@ -1,1 +1,2 @@\n // @ts-ignore\n+const a = 1;\n")).toEqual([]);
  });
});

describe("SUPPRESSION_ADDED", () => {
  const ok: Checks = {
    buildExit: 0, testExit: 0, lintExit: 0, infraError: false, filesChanged: 1, linesChanged: 1,
    outOfScopeFiles: [], newSonarIssues: null, gateStatus: null, targetIssuesPresent: null,
  };
  const limits = { maxFiles: 3, maxLines: 80 };

  it("rejects before the Sonar results are needed", () => {
    expect(decideVerdict({ ...ok, suppressionsAdded: 1 }, limits)).toEqual({ verdict: "REJECT", reasonCode: "SUPPRESSION_ADDED" });
    expect(decideVerdict(ok, limits).reasonCode).toBe("SONAR_TIMEOUT");
  });

  it("is retryable, repairable and a lesson reason", () => {
    expect(REASONS.SUPPRESSION_ADDED).toMatchObject({ retryable: true, countsTowardPause: true });
    expect(isRepairable("SUPPRESSION_ADDED")).toBe(true);
    expect(LESSON_REASONS).toContain("SUPPRESSION_ADDED");
  });

  it("gives the repair round the suppressions as evidence", () => {
    const result: Json = { ok: false, suppressions: [{ file: "src/a.ts", line: 4, text: "// @ts-ignore", kind: "@ts-ignore" }] };
    const row: StepRow = {
      itemId: "i", attempt: 1, step: "local_checks", status: "done", interruptedCount: 0, result, firstStartedUtc: null, finishedUtc: null,
    };
    const text = failureEvidence([row], "SUPPRESSION_ADDED");
    expect(text).toContain("Remove the suppression");
    expect(text).toContain("src/a.ts:4 // @ts-ignore");
  });

  it("tells the fixer never to add suppressions", () => {
    const prompt = buildFixerPrompt({
      item: { rule: "S1", file: "a.ts" }, issues: [], fileExcerpt: "", ruleName: "r", limits,
    });
    expect(prompt).toContain("Never add or widen `eslint-disable`, `@ts-ignore`, `NOSONAR`");
  });
});
