import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeLedger,
  createRun,
  insertItem,
  listEvents,
  nextItem,
  openLedger,
  writeOutcome,
  type Ledger,
} from "../src/ledger/db.js";
import { checkPausedRules, pausedRules } from "../src/memory/pause.js";
import { ruleRecord } from "../src/memory/record.js";

const T0 = Date.parse("2026-01-01T00:00:00Z");
const MIN = 60_000;

let dir: string;
let clock: number;
let ledger: Ledger;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rule-memory-"));
  clock = T0;
  ledger = openLedger(join(dir, "l.sqlite"), { now: () => new Date(clock).toISOString() });
  createRun(ledger, "night-1", "night");
  createRun(ledger, "demo-1", "demo");
});
afterEach(() => {
  closeLedger(ledger);
  rmSync(dir, { recursive: true, force: true });
});

let n = 0;
function outcome(rule: string | null, verdict: string, reason: string | null, opts: { run?: string; attempt?: number; id?: string; human?: string } = {}) {
  const itemId = opts.id ?? `i${n++}`;
  writeOutcome(
    ledger,
    { itemId, attempt: opts.attempt ?? 1, verdict, reasonCode: reason, humanDecision: opts.human ?? null },
    { runId: opts.run ?? "night-1", ruleKey: rule },
  );
}

describe("ruleRecord", () => {
  it("counts final outcomes and lists the last three rejection reasons newest first", () => {
    outcome("r", "KEEP", null, { human: "merged" });
    outcome("r", "REJECT", "BUILD_FAIL");
    clock += MIN;
    outcome("r", "REJECT", "TEST_FAIL", { human: "closed" });
    clock += MIN;
    outcome("r", "REJECT", "LINT_FAIL");
    clock += MIN;
    outcome("r", "REJECT", "GATE_FAILED");
    expect(ruleRecord(ledger, "r")).toEqual({
      kept: 1, rejected: 4, merged: 1, closed: 1, lastReasons: ["GATE_FAILED", "LINT_FAIL", "TEST_FAIL"],
    });
  });
  it("uses only the highest attempt, night and test runs, and ignores null rule keys", () => {
    outcome("r", "REJECT", "TEST_FAIL", { id: "x", attempt: 1 });
    outcome("r", "KEEP", null, { id: "x", attempt: 2 });
    outcome("r", "KEEP", null, { run: "demo-1" });
    outcome(null, "KEEP", null);
    outcome("other", "KEEP", null);
    expect(ruleRecord(ledger, "r")).toEqual({ kept: 1, rejected: 0, merged: 0, closed: 0, lastReasons: [] });
  });
});

describe("pausedRules", () => {
  const reject3 = () => {
    for (let i = 0; i < 3; i++) {
      outcome("r", "REJECT", "TEST_FAIL");
      clock += MIN;
    }
  };
  it("pauses for 60 minutes after the newest of three counting rejections", () => {
    reject3();
    const last = T0 + 2 * MIN;
    const p = pausedRules(ledger, "night-1", new Date(clock));
    expect(p).toEqual([{ ruleKey: "r", until: new Date(last + 60 * MIN).toISOString() }]);
    expect(pausedRules(ledger, "night-1", new Date(last + 60 * MIN))).toEqual([]);
    expect(pausedRules(ledger, "night-1", new Date(last + 59 * MIN))).toHaveLength(1);
  });
  it("is not triggered when a KEEP is among the last three", () => {
    outcome("r", "REJECT", "TEST_FAIL");
    clock += MIN;
    outcome("r", "KEEP", null);
    clock += MIN;
    outcome("r", "REJECT", "TEST_FAIL");
    expect(pausedRules(ledger, "night-1", new Date(clock))).toEqual([]);
  });
  it("ignores reasons that do not count and other runs", () => {
    outcome("r", "REJECT", "TEST_FAIL");
    outcome("r", "REJECT", "INFRA_FAIL");
    outcome("r", "REJECT", "TEST_FAIL");
    outcome("r", "REJECT", "TEST_FAIL", { run: "demo-1" });
    outcome("r", "REJECT", null);
    expect(pausedRules(ledger, "night-1", new Date(clock))).toEqual([]);
  });
  it("writes one rule_paused event per pause", () => {
    reject3();
    checkPausedRules(ledger, "night-1", new Date(clock));
    checkPausedRules(ledger, "night-1", new Date(clock));
    expect(listEvents(ledger, "night-1").filter((e) => e.type === "rule_paused")).toHaveLength(1);
  });
});

describe("nextItem with paused rules", () => {
  it("skips queued items of paused rules but keeps them queued", () => {
    insertItem(ledger, { id: "a", runId: "night-1", ruleKey: "r1", file: "f1" });
    insertItem(ledger, { id: "b", runId: "night-1", ruleKey: "r2", file: "f2" });
    expect(nextItem(ledger, ["r1"])?.id).toBe("b");
    expect(nextItem(ledger, ["r1", "r2"])).toBeUndefined();
    expect(nextItem(ledger)?.id).toBe("a");
  });
});
