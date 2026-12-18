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
      "`src/a.ts`", "`*.test.*`", "at most 3 files", "80 changed lines", "Do not run commands", "Do not commit", "## Task",
      "The SonarQube finding is the target", "Do not argue that the finding is a false positive", "S8786",
      "anchor the pattern", "bound the repetition", "Change nothing only if every rewrite would change behaviour, and then say which behaviour"]) {
      expect(p).toContain(s);
    }
  });
  it("omits optional parts by default", () => {
    const p = buildFixerPrompt({ ...base, examples: [] });
    for (const s of ["Track record", "Past examples", "Previous attempt"]) expect(p).not.toContain(s);
  });
  it("adds optional parts when given", () => {
    const p = buildFixerPrompt({
      ...base, ruleRecord: { kept: 0, rejected: 1, merged: 4, closed: 0, lastReasons: ["TEST_FAIL"] },
      examples: [{ outcome: "merged", diff: "+a" }, { outcome: "rejected", diff: "-b" }],
      retry: { failure: "boom", previousDiff: "+old" },
    });
    for (const s of ["1 rejected (TEST_FAIL), 4 merged by a person", "### Merged", "+a", "### Rejected", "-b", "boom", "+old"]) expect(p).toContain(s);
  });
  it("truncates retry text to 3000 characters", () => {
    const p = buildFixerPrompt({ ...base, retry: { failure: "F".repeat(5000), previousDiff: "D".repeat(3000) } });
    expect(p).toContain("F".repeat(3000));
    expect(p).not.toContain("F".repeat(3001));
    expect(p).toContain("D".repeat(3000));
  });
});

describe("rule record section", () => {
  const rec = { kept: 6, rejected: 2, merged: 1, closed: 0, lastReasons: ["TEST_FAIL", "TARGET_ISSUE_PRESENT"] };
  it("renders one sentence", () => {
    const p = buildFixerPrompt({ ...base, ruleRecord: rec });
    expect(p).toContain("## Track record for this rule");
    expect(p).toContain("This rule so far: 6 kept, 2 rejected (TEST_FAIL, TARGET_ISSUE_PRESENT), 1 merged by a person, 0 closed by a person.");
  });
  it("renders the all-zero record", () => {
    const p = buildFixerPrompt({ ...base, ruleRecord: { kept: 0, rejected: 0, merged: 0, closed: 0, lastReasons: [] } });
    expect(p).toContain("No earlier attempts on this rule.");
  });
  it("leaves the section out when withMemory is false", () => {
    const p = buildFixerPrompt({ ...base, ruleRecord: rec, withMemory: false });
    expect(p).not.toContain("Track record");
  });
});
