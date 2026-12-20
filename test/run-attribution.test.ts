import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildNow,
  buildOverview,
  buildTouchPoints,
  getRunDetail,
  listRuns,
} from "../src/dashboard/data.js";
import {
  attemptsWorkedInRun,
  closeLedger,
  createRun,
  finishStep,
  insertItem,
  itemsWorkedInRun,
  listAttemptResults,
  listRunActivity,
  listWorkedItems,
  openLedger,
  recordEvent,
  setItemStatus,
  startStep,
  writeOutcome,
  type Ledger,
} from "../src/ledger/db.js";
import { buildFacts } from "../src/report/facts.js";
import { renderReport } from "../src/report/template.js";

const SCOUT = "test-b2";
const NIGHT_A = "night-2026-12-18";
const NIGHT_B = "night-2026-12-19";
/** Shortly after night B's heartbeat: night B is still going. */
const NOW_B = "2026-12-19T20:05:30.000Z";

let dir: string;
let ledger: Ledger;
let clock = "2026-12-10T10:00:00.000Z";
const at = (iso: string): void => {
  clock = iso;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "attribution-"));
  clock = "2026-12-10T10:00:00.000Z";
  ledger = openLedger(join(dir, "l.db"), { now: () => clock });
});
afterEach(() => {
  closeLedger(ledger);
  rmSync(dir, { recursive: true, force: true });
});

function fixedStep(itemId: string, attempt: number, from: string, to: string): void {
  at(from);
  startStep(ledger, { itemId, attempt, step: "fixed" });
  at(to);
  finishStep(ledger, { itemId, attempt, step: "fixed" }, "done", { ok: true });
}

/**
 * Shaped like the real ledger: a test run scouts every live item; night A works on them and exits,
 * night B repairs `y` and is still going.
 * Night A: `x` REJECT then KEEP (PR 5), `y` REJECT LINT_FAIL, `z` taken up but cut by the window end.
 * Night B: `y` KEEP on attempt 2 (PR 6).
 */
function seedRealShape(): void {
  createRun(ledger, SCOUT, "test");
  recordEvent(ledger, { runId: SCOUT, type: "process_started" });
  for (const [id, rule] of [["x", "r:S1"], ["y", "r:S2"], ["z", "r:S1"]] as const) {
    insertItem(ledger, { id, runId: SCOUT, ruleKey: rule, file: `src/${id}.ts` });
  }
  recordEvent(ledger, { runId: SCOUT, type: "process_exited", detail: { code: 0 } });

  at("2026-12-18T20:00:00.000Z");
  createRun(ledger, NIGHT_A, "night");
  recordEvent(ledger, { runId: NIGHT_A, type: "process_started" });
  at("2026-12-18T20:01:00.000Z");
  recordEvent(ledger, { runId: NIGHT_A, type: "step_started", itemId: "x", attempt: 1, step: "fixed" });
  fixedStep("x", 1, "2026-12-18T20:01:00.000Z", "2026-12-18T20:01:30.000Z");
  writeOutcome(ledger, { itemId: "x", attempt: 1, verdict: "REJECT", reasonCode: "TEST_FAIL" }, { runId: NIGHT_A });
  at("2026-12-18T20:05:00.000Z");
  writeOutcome(ledger, { itemId: "x", attempt: 2, verdict: "KEEP" }, { runId: NIGHT_A, prNumber: 5, linesChanged: 3 });
  setItemStatus(ledger, "x", "kept");
  at("2026-12-18T20:10:00.000Z");
  recordEvent(ledger, { runId: NIGHT_A, type: "step_done", itemId: "y", attempt: 1, step: "verdict" });
  writeOutcome(ledger, { itemId: "y", attempt: 1, verdict: "REJECT", reasonCode: "LINT_FAIL" }, { runId: NIGHT_A });
  at("2026-12-18T20:30:00.000Z");
  recordEvent(ledger, { runId: NIGHT_A, type: "step_started", itemId: "z", attempt: 1, step: "fixed" });
  at("2026-12-19T02:00:00.000Z");
  recordEvent(ledger, { runId: NIGHT_A, type: "process_exited", detail: { code: 0 } });

  at("2026-12-19T20:00:00.000Z");
  createRun(ledger, NIGHT_B, "night");
  recordEvent(ledger, { runId: NIGHT_B, type: "process_started" });
  at("2026-12-19T20:01:00.000Z");
  recordEvent(ledger, { runId: NIGHT_B, type: "step_started", itemId: "y", attempt: 2, step: "fixed" });
  fixedStep("y", 2, "2026-12-19T20:01:00.000Z", "2026-12-19T20:02:00.000Z");
  writeOutcome(ledger, { itemId: "y", attempt: 2, verdict: "KEEP" }, { runId: NIGHT_B, prNumber: 6 });
  setItemStatus(ledger, "y", "kept");
  at("2026-12-19T20:05:00.000Z");
  recordEvent(ledger, { runId: NIGHT_B, type: "heartbeat" });
}

describe("work attribution helpers", () => {
  it("lists the items and attempts a run worked on, first touched first, never by the scout run", () => {
    seedRealShape();
    expect(itemsWorkedInRun(ledger, NIGHT_A)).toEqual(["x", "y", "z"]);
    expect(itemsWorkedInRun(ledger, NIGHT_B)).toEqual(["y"]);
    expect(itemsWorkedInRun(ledger, SCOUT)).toEqual([]);
    expect(attemptsWorkedInRun(ledger, NIGHT_A)).toEqual([
      { itemId: "x", attempt: 1 },
      { itemId: "x", attempt: 2 },
      { itemId: "y", attempt: 1 },
      { itemId: "z", attempt: 1 },
    ]);
    expect(listWorkedItems(ledger).map((w) => `${w.itemId}@${w.runId}`)).toEqual([
      `x@${NIGHT_A}`,
      `y@${NIGHT_A}`,
      `z@${NIGHT_A}`,
      `y@${NIGHT_B}`,
    ]);
    expect(listAttemptResults(ledger, NIGHT_B)).toEqual([
      { itemId: "y", attempt: 2, runId: NIGHT_B, verdict: "KEEP", reasonCode: null, prNumber: 6, linesChanged: null },
    ]);
  });

  it("places an outcome without a run in the run of its attempt's events, else the scout run", () => {
    createRun(ledger, SCOUT, "test");
    insertItem(ledger, { id: "w", runId: SCOUT, ruleKey: "r", file: "w.ts" });
    insertItem(ledger, { id: "v", runId: SCOUT, ruleKey: "r", file: "v.ts" });
    createRun(ledger, NIGHT_A, "night");
    recordEvent(ledger, { runId: NIGHT_A, type: "step_started", itemId: "w", attempt: 1, step: "fixed" });
    writeOutcome(ledger, { itemId: "w", attempt: 1, verdict: "REJECT", reasonCode: "CRASH_LOOP" });
    writeOutcome(ledger, { itemId: "v", attempt: 1, verdict: "KEEP" });
    writeOutcome(ledger, { itemId: "v", attempt: 0, verdict: "KEEP" });
    expect(listAttemptResults(ledger).map((a) => [a.itemId, a.attempt, a.runId])).toEqual([
      ["w", 1, NIGHT_A],
      ["v", 1, SCOUT],
    ]);
    expect(itemsWorkedInRun(ledger, NIGHT_A)).toEqual(["w"]);
  });

  it("reads each run's process state from its events", () => {
    seedRealShape();
    const all = listRunActivity(ledger);
    expect(all.get(NIGHT_A)).toMatchObject({ started: true, exited: true, exitUtc: "2026-12-19T02:00:00.000Z" });
    expect(all.get(NIGHT_B)).toMatchObject({ started: true, exited: false, exitUtc: null, lastEventUtc: "2026-12-19T20:05:00.000Z" });
    expect([...listRunActivity(ledger, NIGHT_B).keys()]).toEqual([NIGHT_B]);
    createRun(ledger, "test-exit-only", "test");
    recordEvent(ledger, { runId: "test-exit-only", type: "process_exited", detail: { code: 0 } });
    expect(listRunActivity(ledger, "test-exit-only").get("test-exit-only")).toMatchObject({ started: false, exited: true });
  });
});

describe("morning report attribution", () => {
  it("counts a live item in the night that worked on it, with its verdict, PR, reason and fixer time", () => {
    seedRealShape();
    const f = buildFacts(ledger, NIGHT_A, "o/r", "2026-12-19T03:00:00.000Z");
    expect(f).toMatchObject({
      itemsTried: 2,
      itemsKept: 1,
      itemsRejected: 1,
      itemsRepaired: 1,
      keptPercent: "50%",
      tirionSeconds: 30,
      exitedCleanly: true,
      stillGoing: false,
      endedIst: "2026-12-19T07:30:00.000+05:30",
    });
    expect(f.keptPrs).toEqual([{ itemId: "x", prNumber: 5, url: "https://github.com/o/r/pull/5" }]);
    expect(f.rejectedReasons).toMatchObject([{ code: "LINT_FAIL", count: 1 }]);
    expect(f.attemptReasons).toEqual([
      { attempt: 1, reasons: [{ code: "TEST_FAIL", count: 1 }, { code: "LINT_FAIL", count: 1 }] },
      { attempt: 2, reasons: [{ code: "KEEP", count: 1 }] },
    ]);
    const text = renderReport(f, null);
    expect(text).toContain("Tried 2, kept 1, rejected 1.");
    expect(text).toContain(", ended 2026-12-19T07:30:00.000+05:30. It exited cleanly.");
  });

  it("does not count an item as tried in the run that only scouted it", () => {
    seedRealShape();
    const f = buildFacts(ledger, SCOUT, "o/r", NOW_B);
    expect(f).toMatchObject({ itemsTried: 0, itemsKept: 0, itemsRejected: 0, keptPercent: null, tirionSeconds: 0 });
    expect(f.keptPrs).toEqual([]);
  });

  it("counts an item repaired in a later night in that night too, and says the night is still going", () => {
    seedRealShape();
    const f = buildFacts(ledger, NIGHT_B, "o/r", NOW_B);
    expect(f).toMatchObject({
      itemsTried: 1,
      itemsKept: 1,
      itemsRejected: 0,
      itemsRepaired: 1,
      tirionSeconds: 60,
      exitedCleanly: false,
      stillGoing: true,
      endedIst: null,
      downSinceIst: null,
    });
    expect(f.keptPrs.map((p) => p.prNumber)).toEqual([6]);
    expect(buildFacts(ledger, NIGHT_B, "o/r", "2026-12-20T20:00:00.000Z").stillGoing).toBe(false);
  });

  it("counts an item rejected then kept in the same night once, as kept", () => {
    seedRealShape();
    const f = buildFacts(ledger, NIGHT_A, "o/r");
    expect(f.keptPrs.filter((p) => p.itemId === "x")).toHaveLength(1);
    expect(f.rejectedReasons.map((r) => r.code)).not.toContain("TEST_FAIL");
  });

  it("leaves bench copies out of the report", () => {
    seedRealShape();
    insertItem(ledger, { id: "x-copy", runId: NIGHT_A, ruleKey: "r:S1", file: "src/x.ts", benchOf: "x" });
    writeOutcome(ledger, { itemId: "x-copy", attempt: 1, verdict: "KEEP" }, { runId: NIGHT_A });
    expect(buildFacts(ledger, NIGHT_A, "o/r").itemsTried).toBe(2);
  });
});

describe("dashboard attribution", () => {
  it("shows non-zero live totals when the scout run is not the work run, each item once", () => {
    seedRealShape();
    const o = buildOverview(ledger, "o/r");
    expect(o.runs).toEqual({ live: 2, bench: 1, other: 0 });
    expect(o.tally).toMatchObject({ tried: 2, kept: 2, rejected: 0, firstTryKept: 0, neededRepair: 2, repairedKept: 2 });
    expect(o.keptFixes.map((k) => [k.itemId, k.runId, k.prNumber, k.attempts])).toEqual([
      ["x", NIGHT_A, 5, 2],
      ["y", NIGHT_B, 6, 2],
    ]);
    expect(o.rejectionReasons).toEqual([]);
    expect(o.nights).toEqual([
      { runId: NIGHT_A, startedUtc: "2026-12-18T20:00:00.000Z", kept: 1, rejected: 1 },
      { runId: NIGHT_B, startedUtc: "2026-12-19T20:00:00.000Z", kept: 1, rejected: 0 },
    ]);
    expect(buildOverview(ledger, null, "all").tally).toMatchObject({ tried: 2, kept: 2 });
  });

  it("lists an item worked in two runs in both runs, by its last attempt in each", () => {
    seedRealShape();
    const runs = listRuns(ledger);
    expect(runs.find((r) => r.runId === NIGHT_A)).toMatchObject({
      tried: 2,
      kept: 1,
      rejected: 1,
      repaired: 1,
      endedUtc: "2026-12-19T02:00:00.000Z",
    });
    expect(runs.find((r) => r.runId === NIGHT_B)).toMatchObject({ tried: 1, kept: 1, rejected: 0, endedUtc: null });
    expect(runs.find((r) => r.runId === SCOUT)).toMatchObject({ group: "bench", tried: 0 });

    const a = getRunDetail(ledger, NIGHT_A, "o/r");
    expect(a?.run).toMatchObject({ tried: 2, kept: 1 });
    expect(a?.items.map((i) => [i.id, i.runId, i.attempts, i.verdict, i.reasonCode, i.prUrl])).toEqual([
      ["x", NIGHT_A, 2, "KEEP", null, "https://github.com/o/r/pull/5"],
      ["y", NIGHT_A, 1, "REJECT", "LINT_FAIL", null],
      ["z", NIGHT_A, 0, null, null, null],
    ]);
    expect(getRunDetail(ledger, NIGHT_B, null)?.items.map((i) => [i.id, i.attempts, i.verdict, i.prNumber])).toEqual([
      ["y", 2, "KEEP", 6],
    ]);
    expect(getRunDetail(ledger, SCOUT, null)?.items).toEqual([]);
  });

  it("groups touch points by each item's final attempt and follows the night still going", () => {
    seedRealShape();
    const t = buildTouchPoints(ledger);
    expect(t.files.map((f) => [f.key, f.tried, f.kept, f.rejected, f.linesChanged])).toEqual([
      ["src/x.ts", 1, 1, 0, 3],
      ["src/y.ts", 1, 1, 0, 0],
    ]);
    expect(t.rules.map((r) => [r.key, r.tried, r.keptRate])).toEqual([
      ["r:S1", 1, 1],
      ["r:S2", 1, 1],
    ]);
    const now = buildNow(ledger, NOW_B);
    expect(now.run).toMatchObject({ runId: NIGHT_B, kind: "night" });
    expect(now.current).toMatchObject({ itemId: "y", attempt: 2, step: "fixed" });
  });
});
