import { describe, expect, it } from "vitest";
import { REASONS, KEEP, type ReasonCode } from "../src/reasons.js";

const retryable: ReasonCode[] = ["BUILD_FAIL", "TEST_FAIL", "LINT_FAIL", "DIFF_TOO_LARGE", "FILE_OUT_OF_SCOPE", "NEW_SONAR_ISSUES", "GATE_FAILED", "TARGET_ISSUE_PRESENT", "SUPPRESSION_ADDED"];
const pausing: ReasonCode[] = [...retryable, "TIRION_NO_CHANGE", "NEEDS_PERMISSION", "TIRION_TIMEOUT"];

describe("REASONS", () => {
  it("has 23 codes including RULE_PAUSED", () => {
    expect(Object.keys(REASONS)).toHaveLength(23);
    expect(REASONS.RULE_PAUSED).toMatchObject({ retryable: false, countsTowardPause: false });
    expect(KEEP).toBe("KEEP");
  });
  for (const [code, info] of Object.entries(REASONS)) {
    it(`${code} flags and sentence`, () => {
      expect(info.sentence.length).toBeGreaterThan(5);
      expect(info.retryable).toBe(retryable.includes(code as ReasonCode));
      expect(info.countsTowardPause).toBe(pausing.includes(code as ReasonCode));
    });
  }
});
