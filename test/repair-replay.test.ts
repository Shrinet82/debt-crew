import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { benchRunId, readBenchKind, REPAIR_KIND } from "../src/bench/bench.js";
import { listBenchLabels } from "../src/bench/report.js";
import {
  EMPTY_MEMORY,
  listRepairCandidates,
  parseLimit,
  readStoredCorpus,
  repairCopyId,
  seedCopy,
  selectCorpus,
  type ReplaySource,
} from "../src/bench/repair-replay.js";
import {
  buildRepairReport,
  formatRate,
  formatRepairReport,
  rateOf,
  replayStatus,
  type ReplayRow,
} from "../src/bench/repair-report.js";
import {
  closeLedger,
  createRun,
  finishStep,
  getItem,
  getStep,
  insertItem,
  listDistillOutcomes,
  listEvents,
  listMemoryOutcomes,
  listOutcomes,
  openLedger,
  recordEvent,
  writeOutcome,
  type Json,
  type Ledger,
} from "../src/ledger/db.js";

let dir: string;
let ledger: Ledger;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "replay-"));
  ledger = openLedger(join(dir, "l.db"));
  createRun(ledger, "night-1", "night");
});

afterEach(() => {
  closeLedger(ledger);
  rmSync(dir, { recursive: true, force: true });
});

interface Seed {
  id: string;
  attempt?: number;
  reason: string | null;
  verdict?: string;
  sha?: string | null;
  benchOf?: string;
  benchArm?: string;
  memory?: boolean;
}

function failed(s: Seed): void {
  insertItem(ledger, {
    id: s.id,
    runId: "night-1",
    ruleKey: "js:S1",
    file: "src/a.js",
    issueKeys: ["K1"],
    baseSha: "base",
    severity: "MAJOR",
    benchOf: s.benchOf ?? null,
    benchLabel: s.benchOf === undefined ? null : "x",
    benchArm: s.benchArm ?? null,
  });
  const attempt = s.attempt ?? 1;
  const key = (step: string) => ({ itemId: s.id, attempt, step });
  finishStep(ledger, key("claimed"), "done", { ok: true, issues: [] });
  finishStep(ledger, key("worktree"), "done", { ok: true, path: `/w/worktrees/${s.id}`, startSha: "base" });
  if (s.memory !== false) {
    finishStep(ledger, key("memory"), "done", { snapshot: "h", examples: [], withMemory: true, lessonIds: ["L1"] });
  }
  finishStep(ledger, key("fixed"), "done", s.sha === null ? { ok: false, reasonCode: "TIRION_NO_CHANGE" } : { ok: true, sha: s.sha ?? `sha-${s.id}`, summary: "" });
  finishStep(ledger, key("local_checks"), "done", { ok: false, reasonCode: s.reason, buildExit: 1, output: { build: "x.js: Error: Unterminated regexp literal" } });
  finishStep(ledger, key("verdict"), "done", { verdict: s.verdict ?? "REJECT", reason_code: s.reason });
  writeOutcome(ledger, { itemId: s.id, attempt, verdict: s.verdict ?? "REJECT", reasonCode: s.reason }, { diff: "+x", runId: "night-1", ruleKey: "js:S1", file: "src/a.js" });
}

const source = (itemId: string, reason = "BUILD_FAIL", rootId = itemId): ReplaySource => ({
  itemId,
  attempt: 1,
  reason,
  rootId,
  fixSha: `sha-${itemId}`,
});

describe("repair replay corpus", () => {
  beforeEach(() => {
    failed({ id: "a", reason: "BUILD_FAIL" });
    failed({ id: "a-old-repair", reason: "BUILD_FAIL", benchOf: "a", benchArm: "repair" });
    failed({ id: "a-x-with", reason: "NEW_SONAR_ISSUES", benchOf: "a", benchArm: "with" });
    failed({ id: "b", reason: "TIRION_NO_CHANGE", sha: null });
    failed({ id: "c", reason: "DIFF_TOO_LARGE" });
    failed({ id: "c", attempt: 2, reason: "TEST_FAIL" });
    failed({ id: "d", reason: "TEST_FAIL", sha: "gone" });
    failed({ id: "e", reason: null, verdict: "KEEP" });
    failed({ id: "f", reason: "WINDOW_END" });
  });

  it("takes repairable first attempts, skips repair copies and maps bench copies to the original", async () => {
    expect(listRepairCandidates(ledger).map((c) => c.itemId)).toEqual(["a", "a-x-with", "d"]);
    const corpus = await selectCorpus(ledger, async (sha) => sha !== "gone");
    expect(corpus.sources).toEqual([
      { itemId: "a", attempt: 1, reason: "BUILD_FAIL", rootId: "a", fixSha: "sha-a" },
      { itemId: "a-x-with", attempt: 1, reason: "NEW_SONAR_ISSUES", rootId: "a", fixSha: "sha-a-x-with" },
    ]);
    expect(corpus.excluded).toEqual([{ itemId: "d", attempt: 1, reason: "TEST_FAIL", why: "missing_commit" }]);
  });

  it("takes the first n with --limit and checks no commit past it", async () => {
    const checked: string[] = [];
    const corpus = await selectCorpus(
      ledger,
      async (sha) => {
        checked.push(sha);
        return true;
      },
      1,
    );
    expect(corpus.sources.map((s) => s.itemId)).toEqual(["a"]);
    expect(corpus.excluded).toEqual([]);
    expect(checked).toEqual(["sha-a"]);
  });

  it("parses --limit", () => {
    expect(parseLimit(undefined)).toBeUndefined();
    expect(parseLimit("3")).toBe(3);
    for (const bad of ["0", "-1", "x", "1.5"]) expect(parseLimit(bad)).toBeNull();
  });
});

describe("seeding a repair copy", () => {
  it("imports the source attempt as attempt 1, rewrites only the worktree path, and repeats safely", () => {
    failed({ id: "a-x-with", reason: "BUILD_FAIL", benchOf: "a", benchArm: "with" });
    createRun(ledger, benchRunId("r"), "test");
    const target = { source: source("a-x-with", "BUILD_FAIL", "a"), label: "r", runId: benchRunId("r"), worktree: "/w/worktrees/copy" };
    const copy = seedCopy(ledger, target);
    expect(copy).toBe(repairCopyId("a-x-with", "r"));
    expect(seedCopy(ledger, target)).toBe(copy);

    expect(getItem(ledger, copy)).toMatchObject({ benchOf: "a", benchLabel: "r", benchArm: "repair", baseSha: "base", status: "queued" });
    for (const step of ["claimed", "memory", "fixed", "local_checks", "verdict"]) {
      expect(getStep(ledger, { itemId: copy, attempt: 1, step })).toMatchObject({
        status: "done",
        result: getStep(ledger, { itemId: "a-x-with", attempt: 1, step })?.result as Json,
      });
    }
    expect(getStep(ledger, { itemId: copy, attempt: 1, step: "worktree" })?.result).toEqual({
      ok: true,
      path: "/w/worktrees/copy",
      startSha: "base",
    });
    expect(listOutcomes(ledger, copy)).toMatchObject([{ attempt: 1, verdict: "REJECT", reasonCode: "BUILD_FAIL" }]);
    const seeded = listEvents(ledger, benchRunId("r")).filter((e) => e.type === "repair_seeded");
    expect(seeded).toMatchObject([
      { itemId: copy, detail: { sourceItem: "a-x-with", sourceAttempt: 1, reason: "BUILD_FAIL", memory: "copied" } },
    ]);
    expect(listMemoryOutcomes(ledger).map((o) => o.itemId)).not.toContain(copy);
    expect(listDistillOutcomes(ledger).map((o) => o.itemId)).not.toContain(copy);
  });

  it("stores an empty memory result when the source kept none, so no retrieval runs", () => {
    failed({ id: "a", reason: "TEST_FAIL", memory: false });
    createRun(ledger, benchRunId("r"), "test");
    const copy = seedCopy(ledger, { source: source("a", "TEST_FAIL"), label: "r", runId: benchRunId("r"), worktree: "/w" });
    expect(getStep(ledger, { itemId: copy, attempt: 1, step: "memory" })).toMatchObject({ status: "done", result: EMPTY_MEMORY });
  });

  it("refuses an unknown source", () => {
    expect(() => seedCopy(ledger, { source: source("nope"), label: "r", runId: "night-1", worktree: "/w" })).toThrow(/unknown source/);
  });
});

const row = (status: ReplayRow["status"], sourceReason = "BUILD_FAIL"): ReplayRow => ({
  sourceItem: "s",
  sourceReason,
  copyId: "c",
  verdict: null,
  reason: null,
  status,
});

describe("repair replay report", () => {
  it("classifies replays", () => {
    expect(replayStatus({ verdict: "KEEP", reason: null }, true)).toBe("repaired");
    expect(replayStatus({ verdict: "REJECT", reason: "TEST_FAIL" }, false)).toBe("not_repaired");
    expect(replayStatus({ verdict: "REJECT", reason: "TIRION_NO_CHANGE" }, false)).toBe("not_repaired");
    expect(replayStatus({ verdict: "REJECT", reason: "INFRA_FAIL" }, false)).toBe("run_error");
    expect(replayStatus({ verdict: "REJECT", reason: "SONAR_TIMEOUT" }, false)).toBe("run_error");
    expect(replayStatus({ verdict: "REJECT", reason: "WINDOW_END" }, false)).toBe("window_end");
    expect(replayStatus(null, true)).toBe("window_end");
    expect(replayStatus(null, false)).toBe("run_error");
  });

  it("computes the rate with an exact interval over counted replays only", () => {
    const line = rateOf([row("repaired"), row("not_repaired"), row("run_error"), row("window_end")]);
    expect(line).toMatchObject({ n: 2, repaired: 1, rate: 0.5 });
    expect(line.interval?.low).toBeCloseTo(0.0126, 4);
    expect(line.interval?.high).toBeCloseTo(0.9874, 4);
    expect(formatRate(line)).toBe("50.0% (95% Clopper-Pearson interval 1.3% to 98.7%)");
    expect(rateOf([row("run_error")])).toEqual({ n: 0, repaired: 0, rate: null, interval: null });
    expect(formatRate(rateOf([]))).toBe("n/a");
  });

  it("reads a label's run into numbers, a split by reason, exclusions and a table", () => {
    const runId = benchRunId("r");
    createRun(ledger, runId, "test");
    const sources = [source("s1"), source("s2"), source("s3", "TEST_FAIL"), source("s4", "TEST_FAIL"), source("s5", "TEST_FAIL")];
    recordEvent(ledger, {
      runId,
      type: "bench_config",
      detail: {
        kind: REPAIR_KIND,
        label: "r",
        corpus: sources.length,
        limit: 5,
        sources: sources as unknown as Json,
        excluded: [{ itemId: "d", attempt: 1, reason: "TEST_FAIL", why: "missing_commit" }],
      },
    });
    const a2 = (id: string, verdict: string, reasonCode: string | null) =>
      writeOutcome(ledger, { itemId: repairCopyId(id, "r"), attempt: 2, verdict, reasonCode });
    a2("s1", "KEEP", null);
    a2("s2", "REJECT", "TEST_FAIL");
    a2("s3", "KEEP", null);
    a2("s4", "REJECT", "INFRA_FAIL");
    recordEvent(ledger, { runId, type: "window_end" });

    expect(readBenchKind(ledger, "r")).toBe(REPAIR_KIND);
    expect(readStoredCorpus(ledger, "r")?.sources).toEqual(sources);
    const report = buildRepairReport(ledger, "r");
    expect(report.overall).toMatchObject({ n: 3, repaired: 2 });
    expect(report.byReason.map((r) => [r.reason, r.line.n, r.line.repaired])).toEqual([
      ["BUILD_FAIL", 2, 1],
      ["TEST_FAIL", 1, 1],
    ]);
    expect(report.excluded).toEqual([
      { why: "missing_commit", items: ["d"] },
      { why: "run_error", items: ["s4"] },
      { why: "window_end", items: ["s5"] },
    ]);
    const text = formatRepairReport(report);
    for (const s of [
      "# Repair replay: r",
      "Corpus: 5 failed first attempts (limit 5)",
      "- Replayed: 3",
      "- Repaired (attempt 2 KEEP): 2",
      "- Repair rate: 66.7% (95% Clopper-Pearson interval 9.4% to 99.2%)",
      "| BUILD_FAIL | 2 | 1 | 50.0% | 1.3% to 98.7% |",
      "| TEST_FAIL | 1 | 1 | 100.0% | 2.5% to 100.0% |",
      "## Excluded sources (3)",
      "- missing commit: 1 (d)",
      "- run errors: 1 (s4)",
      "- window end: 1 (s5)",
      "| s1 | BUILD_FAIL | KEEP | - |",
      "| s2 | BUILD_FAIL | REJECT | TEST_FAIL |",
      "| s5 | TEST_FAIL | missing | - |",
    ]) {
      expect(text).toContain(s);
    }
  });

  it("reads an empty report for a label without a repair run and leaves repair runs out of bench labels", () => {
    expect(buildRepairReport(ledger, "none")).toMatchObject({ corpus: 0, limit: null, overall: { n: 0 }, rows: [] });
    expect(formatRepairReport(buildRepairReport(ledger, "none"))).toContain("## Excluded sources (0)");
    createRun(ledger, benchRunId("pairs"), "test");
    recordEvent(ledger, { runId: benchRunId("pairs"), type: "bench_config", detail: { set: "main" } });
    createRun(ledger, benchRunId("rep"), "test");
    recordEvent(ledger, { runId: benchRunId("rep"), type: "bench_config", detail: { kind: REPAIR_KIND } });
    expect(readBenchKind(ledger, "pairs")).toBe("pairs");
    expect(readBenchKind(ledger, "none")).toBeNull();
    expect(listBenchLabels(ledger)).toEqual(["pairs"]);
  });
});
