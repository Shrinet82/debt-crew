import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  binomialTailHalf,
  clopperPearson,
  computeBenchStats,
  type ArmResult,
  type BenchPair,
} from "../src/memory/bench-stats.js";
import { benchRunId, copyId } from "../src/bench/bench.js";
import {
  buildCheckpoint,
  formatReport,
  formatSummary,
  listBenchLabels,
} from "../src/bench/report.js";
import {
  closeLedger,
  createRun,
  finishStep,
  insertBenchmarkItems,
  insertItem,
  openLedger,
  recordEvent,
  startStep,
  writeOutcome,
} from "../src/ledger/db.js";

const res = (kept: boolean, reason: string | null = null, tokens: number | null = null, seconds: number | null = null): ArmResult => ({
  kept,
  reason,
  tokens,
  seconds,
});

/** Builds pairs with the given counts of both kept, only with, only without, neither. */
function fixture(both: number, b: number, c: number, neither: number): BenchPair[] {
  const pairs: BenchPair[] = [];
  const add = (count: number, w: boolean, o: boolean): void => {
    for (let i = 0; i < count; i++) {
      pairs.push({
        itemId: `i${pairs.length}`,
        withResult: res(w, w ? null : "TEST_FAIL"),
        withoutResult: res(o, o ? null : "TEST_FAIL"),
      });
    }
  };
  add(both, true, true);
  add(b, true, false);
  add(c, false, true);
  add(neither, false, false);
  return pairs;
}

describe("binomialTailHalf", () => {
  it("matches hand-computed values", () => {
    expect(binomialTailHalf(7, 6)).toBe(0.0625);
    expect(binomialTailHalf(9, 8)).toBe(0.01953125);
    expect(binomialTailHalf(7, 1)).toBe(127 / 128);
  });

  it("handles empty and out-of-range cases", () => {
    expect(binomialTailHalf(0, 0)).toBe(1);
    expect(binomialTailHalf(4, 5)).toBe(0);
    expect(binomialTailHalf(4, 0)).toBe(1);
  });

  it("stays exact for large counts", () => {
    expect(binomialTailHalf(2000, 2000)).toBeGreaterThanOrEqual(0);
    expect(binomialTailHalf(2000, 1000)).toBeGreaterThan(0.5);
  });
});

describe("clopperPearson", () => {
  it("matches known values", () => {
    const i = clopperPearson(8, 9);
    expect(i.low).toBeCloseTo(0.518, 3);
    expect(i.high).toBeCloseTo(0.997, 3);
  });

  it("covers the edges", () => {
    const zero = clopperPearson(0, 5);
    expect(zero.low).toBe(0);
    expect(zero.high).toBeCloseTo(1 - Math.pow(0.025, 1 / 5), 6);
    const all = clopperPearson(5, 5);
    expect(all.high).toBe(1);
    expect(all.low).toBeCloseTo(Math.pow(0.025, 1 / 5), 6);
  });
});

describe("computeBenchStats", () => {
  it("handles no pairs", () => {
    const s = computeBenchStats([]);
    expect(s).toMatchObject({ n: 0, b: 0, c: 0, effect: null, interval: null, pHelps: null, verdict: "not_testable" });
  });

  it("handles no discordant pairs", () => {
    const s = computeBenchStats(fixture(10, 0, 0, 10));
    expect(s).toMatchObject({ n: 20, effect: 0, interval: null, pHelps: 1, pHarms: 1, verdict: "not_testable" });
  });

  it("reaches memory_helps", () => {
    const s = computeBenchStats(fixture(5, 8, 1, 6));
    expect(s).toMatchObject({ n: 20, b: 8, c: 1, verdict: "memory_helps" });
    expect(s.effect).toBeCloseTo(35, 6);
    expect(s.pHelps).toBe(0.01953125);
    expect(s.interval!.low).toBeCloseTo(((2 * 0.518 - 1) * 9 * 100) / 20, 0);
    expect(s.interval!.high).toBeCloseTo(((2 * 0.997 - 1) * 9 * 100) / 20, 0);
  });

  it("reaches harm_signal", () => {
    const s = computeBenchStats(fixture(5, 1, 8, 6));
    expect(s.verdict).toBe("harm_signal");
    expect(s.pHarms).toBe(0.01953125);
  });

  it("reaches inconclusive", () => {
    const s = computeBenchStats(fixture(5, 6, 1, 8));
    expect(s.pHelps).toBe(0.0625);
    expect(s.verdict).toBe("inconclusive");
  });

  it("is inconclusive when the effect is below 4 points despite a small p", () => {
    const s = computeBenchStats(fixture(0, 14, 1, 385));
    expect(s.effect).toBeCloseTo(3.25, 6);
    expect(s.pHelps!).toBeLessThan(0.05);
    expect(s.verdict).toBe("inconclusive");
  });

  it("is not testable at n = 14 but testable at n = 15", () => {
    expect(computeBenchStats(fixture(0, 8, 1, 5)).verdict).toBe("not_testable");
    expect(computeBenchStats(fixture(0, 8, 1, 6)).verdict).toBe("memory_helps");
  });

  it("is not testable when b + c = 4 but testable at 5", () => {
    expect(computeBenchStats(fixture(10, 4, 0, 10)).verdict).toBe("not_testable");
    expect(computeBenchStats(fixture(10, 5, 0, 10)).verdict).toBe("memory_helps");
  });

  it("counts and lists exclusions without testing them", () => {
    const pairs = [
      ...fixture(5, 8, 1, 6),
      { itemId: "x1", withResult: res(false, "WINDOW_END"), withoutResult: res(true) },
      { itemId: "x2", withResult: res(true), withoutResult: res(false, "SONAR_TIMEOUT") },
      { itemId: "x3", withResult: res(true), withoutResult: null },
      { itemId: "x4", withResult: null, withoutResult: null },
      { itemId: "x5", withResult: res(false, "RULE_PAUSED"), withoutResult: res(false, "CRASH_LOOP") },
    ];
    const s = computeBenchStats(pairs);
    expect(s).toMatchObject({ n: 20, b: 8, c: 1 });
    expect(s.excluded).toEqual([
      { itemId: "x1", reason: "WINDOW_END" },
      { itemId: "x2", reason: "SONAR_TIMEOUT" },
      { itemId: "x3", reason: "MISSING_RUN" },
      { itemId: "x4", reason: "MISSING_RUN" },
      { itemId: "x5", reason: "RULE_PAUSED" },
    ]);
  });

  it("matches every excluding reason as a plain string", () => {
    for (const reason of ["CONFIG_ERROR", "WINDOW_END", "BUDGET_SPENT", "ITEM_STALE", "SONAR_TIMEOUT", "GITHUB_UNAVAILABLE", "CRASH_LOOP", "RULE_PAUSED"]) {
      const s = computeBenchStats([{ itemId: "a", withResult: res(false, reason), withoutResult: res(false) }]);
      expect(s.n).toBe(0);
      expect(s.excluded).toHaveLength(1);
    }
  });

  it("reports kept rates and paired differences from pairs where both are known", () => {
    const s = computeBenchStats([
      { itemId: "a", withResult: res(true, null, 100, 10), withoutResult: res(false, "TEST_FAIL", 300, 40) },
      { itemId: "b", withResult: res(true, null, 500, null), withoutResult: res(true, null, 100, 20) },
      { itemId: "c", withResult: res(false, "TEST_FAIL", null, 30), withoutResult: res(false, "TEST_FAIL", 100, 20) },
    ]);
    expect(s.keptRateWith).toBeCloseTo(2 / 3, 9);
    expect(s.keptRateWithout).toBeCloseTo(1 / 3, 9);
    expect(s.meanTokenDiff).toBe((-200 + 400) / 2);
    expect(s.meanSecondsDiff).toBe((-30 + 10) / 2);
  });

  it("gives null differences when nothing is comparable", () => {
    const s = computeBenchStats([{ itemId: "a", withResult: res(true), withoutResult: res(true) }]);
    expect(s.meanTokenDiff).toBeNull();
    expect(s.meanSecondsDiff).toBeNull();
  });
});

describe("report and compare", () => {
  function build(): ReturnType<typeof openLedger> {
    const dir = mkdtempSync(join(tmpdir(), "bench-stats-"));
    let tick = 0;
    const ledger = openLedger(join(dir, "l.db"), {
      now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString(),
    });
    createRun(ledger, "night-seed", "night");
    const items = ["a", "b", "c"];
    for (const id of items) {
      insertItem(ledger, { id, runId: "night-seed", ruleKey: "r", file: "f.js" });
    }
    insertBenchmarkItems(ledger, items);
    for (const label of ["baseline", "after-night-1"]) {
      createRun(ledger, benchRunId(label), "test");
      recordEvent(ledger, {
        runId: benchRunId(label),
        type: "memory_snapshot",
        detail: { rows: label === "baseline" ? 0 : 7, hash: `hash-${label}` },
      });
      for (const id of items) {
        for (const arm of ["with", "without"] as const) {
          const copy = copyId(id, label, arm);
          insertItem(ledger, { id: copy, runId: benchRunId(label), ruleKey: "r", file: "f.js", benchOf: id, benchLabel: label, benchArm: arm });
          if (label === "after-night-1" && id === "c" && arm === "without") continue;
          const kept = arm === "with" || id === "a";
          const reason = kept ? null : id === "b" ? "TEST_FAIL" : "WINDOW_END";
          writeOutcome(ledger, { itemId: copy, attempt: 1, verdict: kept ? "KEEP" : "REJECT", reasonCode: reason });
          startStep(ledger, { itemId: copy, attempt: 1, step: "fixed" });
          finishStep(ledger, { itemId: copy, attempt: 1, step: "fixed" }, "done", null);
          recordEvent(ledger, { runId: benchRunId(label), itemId: copy, attempt: 1, type: "model_usage", step: "fixed", detail: { input_tokens: 10, output_tokens: 5 } });
        }
      }
    }
    return ledger;
  }

  it("builds a checkpoint from copies and formats the report", () => {
    const ledger = build();
    const report = buildCheckpoint(ledger, "baseline");
    expect(report.stats).toMatchObject({ n: 2, b: 1, c: 0 });
    expect(report.stats.excluded).toEqual([{ itemId: "c", reason: "WINDOW_END" }]);
    expect(report.snapshot).toEqual({ rows: 0, hash: "hash-baseline" });
    expect(report.stats.meanTokenDiff).toBe(0);
    expect(report.stats.meanSecondsDiff).toBe(0);
    const text = formatReport(report);
    expect(text).toContain("Verdict: **not_testable**");
    expect(text).toContain("n (counted pairs): 2");
    expect(text).toContain("hash hash-baseline");
    expect(text).toContain("- c: WINDOW_END");
    expect(text).toContain("| b | kept | not kept | - / TEST_FAIL |");
    ledger.db.close();
  });

  it("lists missing runs as excluded", () => {
    const ledger = build();
    const report = buildCheckpoint(ledger, "after-night-1");
    expect(report.stats.excluded).toEqual([{ itemId: "c", reason: "MISSING_RUN" }]);
    expect(formatReport(report)).toContain("| c | kept | missing |");
    closeLedger(ledger);
  });

  it("summarises checkpoints in run order", () => {
    const ledger = build();
    expect(listBenchLabels(ledger)).toEqual(["baseline", "after-night-1"]);
    const text = formatSummary(listBenchLabels(ledger).map((l) => buildCheckpoint(ledger, l)));
    const rows = text.split("\n").filter((l) => l.startsWith("| ") && !l.includes("---"));
    expect(rows).toHaveLength(3);
    expect(rows[1]).toContain("| baseline | 0 |");
    expect(rows[2]).toContain("| after-night-1 | 7 |");
    expect(rows[2]).toContain("not_testable");
    closeLedger(ledger);
  });

  it("formats an empty checkpoint", () => {
    const text = formatSummary([]);
    expect(text).toContain("| checkpoint |");
  });
});
