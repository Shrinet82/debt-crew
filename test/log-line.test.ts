import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  closeLedger,
  openLedger,
  recordEvent,
  type LedgerEvent,
} from "../src/ledger/db.js";
import { describeStepResult, formatEventLine, formatRedactedLine } from "../src/log-line.js";

const base: LedgerEvent = {
  id: 1,
  tsUtc: "2026-12-17T07:45:42.123Z",
  runId: "test-b3b",
  type: "resumed",
  itemId: "4bf6795793",
  attempt: 0,
  step: "sonar_checked",
  detail: "picked up again at step 7 of 8",
};

describe("formatEventLine", () => {
  it("formats a string detail without milliseconds", () => {
    expect(formatEventLine(base)).toBe(
      "2026-12-17T07:45:42Z test-b3b resumed item=4bf6795793 a=0 step=sonar_checked picked up again at step 7 of 8",
    );
  });

  it("shows object detail as compact JSON", () => {
    expect(formatEventLine({ ...base, detail: { code: 0 } })).toContain('step=sonar_checked {"code":0}');
  });

  it("cuts long detail to 300 characters", () => {
    const line = formatEventLine({ ...base, detail: "x".repeat(500) });
    expect(line.endsWith("x".repeat(300))).toBe(true);
    expect(line.endsWith("x".repeat(301))).toBe(false);
  });

  it("leaves out absent fields", () => {
    const line = formatEventLine({
      ...base,
      runId: null,
      itemId: null,
      attempt: null,
      step: null,
      detail: null,
    });
    expect(line).toBe("2026-12-17T07:45:42Z resumed");
  });
});

describe("formatRedactedLine", () => {
  it("redacts secrets in detail", () => {
    const line = formatRedactedLine({ ...base, detail: "push failed for tok-12345" }, ["tok-12345"]);
    expect(line).toContain("[redacted]");
    expect(line).not.toContain("tok-12345");
  });
});

describe("describeStepResult", () => {
  it("covers skipped, verdict, failed, pr and plain results", () => {
    expect(describeStepResult("pushed", "skipped", { reason: "earlier_step_failed" })).toBe(
      "skipped (earlier_step_failed)",
    );
    expect(describeStepResult("pushed", "skipped", null)).toBe("skipped");
    expect(describeStepResult("verdict", "done", { verdict: "KEEP" })).toBe("KEEP");
    expect(describeStepResult("verdict", "done", { verdict: "REJECT", reason_code: "TEST_FAIL" })).toBe(
      "REJECT TEST_FAIL",
    );
    expect(describeStepResult("verdict", "done", null)).toBe("REJECT");
    expect(describeStepResult("fixed", "done", { ok: false, reason_code: "TIRION_FAILED" })).toBe(
      "failed TIRION_FAILED",
    );
    expect(describeStepResult("fixed", "done", { ok: false })).toBe("failed");
    expect(describeStepResult("pr_opened", "done", { ok: true, number: 12 })).toBe("ok PR #12");
    expect(describeStepResult("claimed", "done", [1])).toBe("ok");
  });
});

describe("ledger event sink", () => {
  it("is called once per recordEvent with the stored row", () => {
    const dir = mkdtempSync(join(tmpdir(), "sink-"));
    const seen: LedgerEvent[] = [];
    const ledger = openLedger(join(dir, "l.db"), {
      now: () => "2026-12-17T00:00:00.000Z",
      onEvent: (e) => seen.push(e),
    });
    recordEvent(ledger, { runId: "r1", type: "a", itemId: "i1", attempt: 2, step: "s", detail: { n: 1 } });
    recordEvent(ledger, { runId: "r1", type: "b" });
    closeLedger(ledger);
    rmSync(dir, { recursive: true, force: true });
    expect(seen).toHaveLength(2);
    expect(seen[0]).toEqual({
      id: 1,
      tsUtc: "2026-12-17T00:00:00.000Z",
      runId: "r1",
      type: "a",
      itemId: "i1",
      attempt: 2,
      step: "s",
      detail: { n: 1 },
    });
    expect(seen[1]).toMatchObject({ id: 2, type: "b", detail: null });
  });
});
