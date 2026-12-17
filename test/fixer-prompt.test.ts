import { describe, expect, it } from "vitest";
import { buildFixerPrompt, type FixerPromptInput } from "../src/agents/fixer-prompt.js";

const base: FixerPromptInput = {
  item: { rule: "ts:S1481", file: "src/a.ts" },
  issues: [
    { key: "k1", rule: "ts:S1481", severity: "MAJOR", type: "CODE_SMELL", component: "p:src/a.ts", file: "src/a.ts", line: 12, message: "Remove unused x" },
    { key: "k2", rule: "ts:S1481", severity: "MAJOR", type: "CODE_SMELL", component: "p:src/a.ts", file: "src/a.ts", line: null, message: "Other" },
  ],
  fileExcerpt: "11 | a\n12 | const x = 1;",
  ruleName: "Unused locals",
  limits: { maxFiles: 3, maxLines: 80 },
};

describe("buildFixerPrompt", () => {
  it("includes required parts", () => {
    const p = buildFixerPrompt(base);
    for (const s of ["ts:S1481", "Unused locals", "line 12: Remove unused x", "line unknown: Other", "12 | const x = 1;",
      "`src/a.ts`", "`*.test.*`", "at most 3 files", "80 changed lines", "Do not run commands", "Do not commit", "change nothing"]) {
      expect(p).toContain(s);
    }
  });
  it("omits optional parts by default", () => {
    const p = buildFixerPrompt({ ...base, examples: [] });
    for (const s of ["Track record", "Past examples", "Previous attempt"]) expect(p).not.toContain(s);
  });
  it("adds optional parts when given", () => {
    const p = buildFixerPrompt({
      ...base, ruleRecord: { merged: 4, rejected: 1 },
      examples: [{ outcome: "merged", diff: "+a" }, { outcome: "rejected", diff: "-b" }],
      retry: { failure: "boom", previousDiff: "+old" },
    });
    for (const s of ["4 merged, 1 rejected", "### Merged", "+a", "### Rejected", "-b", "boom", "+old"]) expect(p).toContain(s);
  });
  it("truncates retry text to 3000 characters", () => {
    const p = buildFixerPrompt({ ...base, retry: { failure: "F".repeat(5000), previousDiff: "D".repeat(3000) } });
    expect(p).toContain("F".repeat(3000));
    expect(p).not.toContain("F".repeat(3001));
    expect(p).toContain("D".repeat(3000));
  });
});
