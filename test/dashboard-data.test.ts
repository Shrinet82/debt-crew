import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeLedger, type Ledger } from "../src/ledger/db.js";
import {
  buildNow,
  buildOverview,
  buildTouchPoints,
  directoryOf,
  getItemDetail,
  getRunDetail,
  groupTouch,
  listBenchmarks,
  listRuns,
  navTargets,
  openReadOnlyLedger,
  readTargetRepo,
  shorten,
  summarizeStep,
  tally,
  type ItemResult,
} from "../src/dashboard/data.js";
import {
  exitNight2,
  NIGHT_1,
  NIGHT_2,
  NOW_LATER,
  NOW_RUNNING,
  seedDashboardLedger,
  XSS_DIFF,
  type SeededLedger,
} from "./fakes/dashboard-ledger.js";

let seeded: SeededLedger;
let ledger: Ledger;
beforeEach(() => {
  seeded = seedDashboardLedger();
  ledger = openReadOnlyLedger(seeded.path, () => NOW_RUNNING);
});
afterEach(() => {
  closeLedger(ledger);
  rmSync(seeded.dir, { recursive: true, force: true });
});

const result = (over: Partial<ItemResult>): ItemResult => ({
  id: "x",
  runId: "night-1",
  kind: "night",
  ruleKey: "r",
  file: "f.ts",
  benchOf: null,
  attempts: 1,
  verdict: "KEEP",
  reasonCode: null,
  firstVerdict: "KEEP",
  linesChanged: 1,
  prNumber: null,
  ...over,
});

describe("openReadOnlyLedger", () => {
  it("opens read-only and refuses writes", () => {
    expect(ledger.db.readonly).toBe(true);
    expect(() => ledger.db.prepare("DELETE FROM runs").run()).toThrow(/readonly/i);
  });

  it("refuses a missing file", () => {
    expect(() => openReadOnlyLedger(join(seeded.dir, "missing.sqlite"))).toThrow();
  });
});

describe("buildOverview", () => {
  it("counts first-try and final kept with a repair, live runs only", () => {
    const o = buildOverview(ledger, "o/r");
    expect(o.scope).toBe("live");
    expect(o.runs).toEqual({ live: 2, bench: 2, other: 0 });
    expect(o.tally).toMatchObject({ tried: 3, kept: 2, rejected: 1, firstTryKept: 1, neededRepair: 2, repairedKept: 1 });
    expect(o.tally.firstTryKeptRate).toBeCloseTo(1 / 3);
    expect(o.tally.finalKeptRate).toBeCloseTo(2 / 3);
    expect(o.keptFixes.map((f) => [f.itemId, f.prNumber, f.prUrl, f.attempts])).toEqual([
      ["a", 11, "https://github.com/o/r/pull/11", 2],
      ["b", 12, "https://github.com/o/r/pull/12", 1],
    ]);
    expect(o.rejectionReasons).toEqual([{ code: "LINT_FAIL", sentence: "Lint failed after the change.", count: 1 }]);
    expect(o.nights).toEqual([
      { runId: NIGHT_1, startedUtc: "2026-12-01T20:00:00.000Z", kept: 2, rejected: 1 },
      { runId: NIGHT_2, startedUtc: "2026-12-02T20:00:00.000Z", kept: 0, rejected: 0 },
    ]);
  });

  it("includes bench copies when asked, and shows PRs without links when there is no repo", () => {
    const o = buildOverview(ledger, null, "all");
    expect(o.tally).toMatchObject({ tried: 6, kept: 4, rejected: 2 });
    expect(o.rejectionReasons.map((r) => r.code)).toEqual(["LINT_FAIL", "TEST_FAIL"]);
    expect(o.keptFixes.find((f) => f.itemId === "a")).toMatchObject({ prNumber: 11, prUrl: null });
  });
});

describe("tally", () => {
  it("handles nothing tried", () => {
    expect(tally([result({ attempts: 0, verdict: null, firstVerdict: null })])).toMatchObject({
      tried: 0,
      firstTryKeptRate: null,
      finalKeptRate: null,
    });
  });
});

describe("buildNow", () => {
  it("shows the running run, its current item, attempt and step", () => {
    const now = buildNow(ledger, NOW_RUNNING);
    expect(now.alive).toBe(true);
    expect(now.run).toMatchObject({ runId: NIGHT_2, kind: "night" });
    expect(now.current).toEqual({ itemId: "e", ruleKey: "ts:S3", file: "lib/e.js", attempt: 1, step: "fixed" });
    expect(now.events[0]).toMatchObject({ type: "heartbeat", runId: NIGHT_2 });
    expect(now.events.length).toBeLessThanOrEqual(50);
    expect(now.events.find((e) => e.type === "step_done")?.detail).toBe("REJECT TEST_FAIL");
  });

  it("shows no run when the events are old", () => {
    const now = buildNow(ledger, NOW_LATER);
    expect(now.alive).toBe(false);
    expect(now.run).toBeNull();
    expect(now.current).toBeNull();
    expect(now.lastEventUtc).toBe("2026-12-02T20:10:00.000Z");
  });

  it("shows no run once the process exited", () => {
    closeLedger(ledger);
    exitNight2(seeded.path);
    ledger = openReadOnlyLedger(seeded.path, () => NOW_RUNNING);
    const now = buildNow(ledger);
    expect(now.alive).toBe(true);
    expect(now.run).toBeNull();
  });
});

describe("runs", () => {
  it("lists every run newest first with counts", () => {
    const runs = listRuns(ledger);
    expect(runs.map((r) => r.runId)).toEqual([NIGHT_2, "test-bench-r1", "test-bench-b1", NIGHT_1]);
    expect(runs.find((r) => r.runId === NIGHT_1)).toMatchObject({
      group: "live",
      tried: 3,
      kept: 2,
      rejected: 1,
      repaired: 2,
      endedUtc: "2026-12-01T20:10:00.000Z",
    });
    expect(runs.find((r) => r.runId === "test-bench-b1")).toMatchObject({ group: "bench", endedUtc: "2026-12-01T23:30:00.000Z" });
    expect(runs.find((r) => r.runId === NIGHT_2)?.endedUtc).toBeNull();
  });

  it("details a run's items", () => {
    const d = getRunDetail(ledger, NIGHT_1, "o/r");
    expect(d?.items.map((i) => [i.id, i.attempts, i.verdict, i.reasonCode, i.prUrl])).toEqual([
      ["a", 2, "KEEP", null, "https://github.com/o/r/pull/11"],
      ["b", 1, "KEEP", null, "https://github.com/o/r/pull/12"],
      ["c", 2, "REJECT", "LINT_FAIL", null],
      ["d", 0, null, null, null],
    ]);
    expect(getRunDetail(ledger, "nope", null)).toBeNull();
  });
});

describe("getItemDetail", () => {
  it("lists attempts with steps, diff, lessons and events", () => {
    const d = getItemDetail(ledger, "a", "o/r");
    expect(d?.item).toMatchObject({ ruleKey: "ts:S1", file: "src/x/a.ts", issueKeys: ["ISSUE-a"], status: "kept" });
    expect(d?.attempts.map((a) => a.attempt)).toEqual([1, 2]);
    const [first, second] = d!.attempts;
    const checks = first!.steps.find((s) => s.step === "local_checks");
    expect(checks?.summary).toBe("failed TEST_FAIL · build exit 0, test exit 1 · 3 lines");
    expect(checks?.outputs).toEqual([{ name: "test", tail: "FAIL a.test.ts <expected>" }]);
    expect(checks?.seconds).toBe(0);
    expect(first!.steps.map((s) => s.step)).not.toContain("memory");
    expect(first!.lessons).toEqual([{ id: "L1", text: "Run the <tests> first.", status: "candidate" }]);
    expect(second).toMatchObject({ verdict: "KEEP", prNumber: 11, prUrl: "https://github.com/o/r/pull/11", diff: XSS_DIFF });
    expect(second!.lessons.map((l) => l.id)).toEqual(["L1"]);
    expect(second!.steps.find((s) => s.step === "sonar_checked")?.summary).toBe("ok · new Sonar issues 0 · gate OK");
    expect(d?.closeout?.status).toBe("done");
    expect(d?.copies.map((c) => c.id)).toEqual(["a-b1-with", "a-b1-without"]);
    expect(d?.events.map((e) => e.type)).toEqual(["step_done"]);
  });

  it("links a bench copy back to its original", () => {
    expect(getItemDetail(ledger, "a-b1-with", null)?.item).toMatchObject({ benchOf: "a", benchLabel: "b1", benchArm: "with" });
    expect(getItemDetail(ledger, "nope", null)).toBeNull();
  });
});

describe("summarizeStep", () => {
  it("summarizes results", () => {
    expect(summarizeStep("skipped", { reason: "earlier_step_failed" }).summary).toBe("skipped (earlier_step_failed)");
    expect(summarizeStep("skipped", null).summary).toBe("skipped");
    expect(summarizeStep("done", { verdict: "REJECT", reason_code: "GATE_FAILED" }).summary).toBe("REJECT GATE_FAILED");
    expect(summarizeStep("done", { verdict: "KEEP" }).summary).toBe("KEEP");
    expect(summarizeStep("done", { ok: false }).summary).toBe("failed");
    expect(summarizeStep("done", { ok: true, number: 4 }).summary).toBe("ok · PR #4");
    expect(summarizeStep("running", null).summary).toBe("running");
  });

  it("shortens long text", () => {
    expect(shorten("abcdef", 3)).toBe("abc…");
    expect(shorten("abc", 3)).toBe("abc");
  });
});

describe("listBenchmarks", () => {
  it("summarizes with/without and repair labels", () => {
    const [pairs, repair] = listBenchmarks(ledger);
    expect(pairs).toMatchObject({ label: "b1", kind: "pairs", error: null, repair: null });
    expect(pairs?.pairs).toMatchObject({ set: "main", lessons: "promoted", repairRounds: 0, n: 1, b: 1, c: 0, keptRateWith: 1, keptRateWithout: 0 });
    expect(repair).toMatchObject({ label: "r1", kind: "repair", pairs: null, error: null });
    expect(repair?.repair).toMatchObject({ corpus: 1, limit: 5, overall: { n: 1, repaired: 1, rate: 1 } });
    expect(repair?.repair?.byReason.map((r) => [r.reason, r.line.repaired])).toEqual([["LINT_FAIL", 1]]);
  });
});

describe("touch points", () => {
  it("groups live items per file, directory and rule", () => {
    const t = buildTouchPoints(ledger);
    expect(t.scope).toBe("live");
    expect(t.files.map((f) => [f.key, f.tried, f.kept, f.rejected, f.linesChanged])).toEqual([
      ["src/y/c.ts", 1, 0, 1, 7],
      ["src/x/a.ts", 1, 1, 0, 4],
      ["src/x/b.ts", 1, 1, 0, 2],
    ]);
    expect(t.directories.map((f) => [f.key, f.tried, f.kept, f.rejected, f.linesChanged])).toEqual([
      ["src/x", 2, 2, 0, 6],
      ["src/y", 1, 0, 1, 7],
    ]);
    expect(t.rules.map((r) => [r.key, r.tried, r.keptRate])).toEqual([
      ["ts:S1", 2, 1],
      ["ts:S2", 1, 0],
    ]);
  });

  it("includes bench copies with the filter", () => {
    const t = buildTouchPoints(ledger, "all");
    expect(t.files[0]).toMatchObject({ key: "src/x/a.ts", tried: 3, kept: 2, rejected: 1 });
  });

  it("groups by any key and finds directories", () => {
    expect(groupTouch([result({ attempts: 0 }), result({ linesChanged: null })], (r) => r.file)).toEqual([
      { key: "f.ts", tried: 1, kept: 1, rejected: 0, keptRate: 1, linesChanged: 0 },
    ]);
    expect(directoryOf("a\\b\\c.ts")).toBe("a/b");
    expect(directoryOf("top.ts")).toBe(".");
  });
});

describe("navTargets", () => {
  it("points at the newest run and the item of the newest item event", () => {
    expect(navTargets(ledger)).toEqual({ latestRunId: NIGHT_2, latestItemId: "e" });
  });
});

describe("readTargetRepo", () => {
  it("reads target.repo and nothing else", () => {
    const file = join(seeded.dir, "c.json");
    writeFileSync(file, JSON.stringify({ target: { repo: "o/r" }, env: { token: "x" } }));
    expect(readTargetRepo(file)).toBe("o/r");
    writeFileSync(file, JSON.stringify({ target: { repo: "not a repo" } }));
    expect(readTargetRepo(file)).toBeNull();
    writeFileSync(file, "{");
    expect(readTargetRepo(file)).toBeNull();
    writeFileSync(file, "[]");
    expect(readTargetRepo(file)).toBeNull();
    expect(readTargetRepo(join(seeded.dir, "missing.json"))).toBeNull();
  });
});
