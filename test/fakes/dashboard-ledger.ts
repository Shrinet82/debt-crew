import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { benchRunId, copyId } from "../../src/bench/bench.js";
import { repairCopyId } from "../../src/bench/repair-replay.js";
import {
  closeLedger,
  createRun,
  finishStep,
  insertItem,
  insertLesson,
  insertSetItems,
  openLedger,
  recordEvent,
  setItemStatus,
  startStep,
  writeOutcome,
  type Json,
  type Ledger,
  type NewItem,
  type StepKey,
} from "../../src/ledger/db.js";

export const NIGHT_1 = "night-2026-12-01";
export const NIGHT_2 = "night-2026-12-02";
export const PAIRS_LABEL = "b1";
export const REPAIR_LABEL = "r1";
/** 30 seconds after the last event of the seeded ledger: the second night looks alive. */
export const NOW_RUNNING = "2026-12-02T20:10:30.000Z";
/** A day later: nothing looks alive. */
export const NOW_LATER = "2026-12-03T20:10:30.000Z";
export const XSS_DIFF = "+const s = '<script>alert(1)</script>';\n";

export interface SeededLedger {
  dir: string;
  /** `<dir>/.nightshift/ledger.sqlite`, the ledger of a repo rooted at `dir`. */
  path: string;
}

/**
 * A closed ledger with two nights (the second still going), a with/without bench and a repair replay.
 * Night 1: `a` kept after a repair, `b` kept first try, `c` rejected twice, `d` never tried.
 * Night 2: `e` is running its fixed step.
 */
export function seedDashboardLedger(): SeededLedger {
  const dir = mkdtempSync(join(tmpdir(), "dashboard-"));
  mkdirSync(join(dir, ".nightshift"));
  const path = join(dir, ".nightshift", "ledger.sqlite");
  let clock = "2026-12-01T20:00:00.000Z";
  const at = (iso: string): void => {
    clock = iso;
  };
  const ledger = openLedger(path, { now: () => clock });
  try {
    seedNight1(ledger, at);
    seedBench(ledger, at);
    seedNight2(ledger, at);
  } finally {
    closeLedger(ledger);
  }
  return { dir, path };
}

type At = (iso: string) => void;

function step(ledger: Ledger, key: StepKey, result: Json, status: "done" | "skipped" = "done"): void {
  startStep(ledger, key);
  finishStep(ledger, key, status, result);
}

function item(ledger: Ledger, runId: string, id: string, ruleKey: string, file: string, extra: Partial<NewItem> = {}): void {
  insertItem(ledger, { id, runId, ruleKey, file, issueKeys: [`ISSUE-${id}`], ...extra });
}

function seedNight1(ledger: Ledger, at: At): void {
  createRun(ledger, NIGHT_1, "night");
  recordEvent(ledger, { runId: NIGHT_1, type: "process_started" });
  item(ledger, NIGHT_1, "a", "ts:S1", "src/x/a.ts");
  item(ledger, NIGHT_1, "b", "ts:S1", "src/x/b.ts");
  item(ledger, NIGHT_1, "c", "ts:S2", "src/y/c.ts");
  item(ledger, NIGHT_1, "d", "ts:S2", "src/y/d.ts");
  insertLesson(ledger, { id: "L1", ruleKey: "ts:S1", reasonCode: "TEST_FAIL", text: "Run the <tests> first.", sourceItemIds: ["z"] });

  at("2026-12-01T20:01:00.000Z");
  step(ledger, { itemId: "a", attempt: 1, step: "memory" }, { lessonIds: ["L1"], examples: [] });
  step(ledger, { itemId: "a", attempt: 1, step: "local_checks" }, {
    ok: false,
    reasonCode: "TEST_FAIL",
    buildExit: 0,
    testExit: 1,
    lintExit: null,
    linesChanged: 3,
    output: { build: "", test: "FAIL a.test.ts <expected>" },
  });
  step(ledger, { itemId: "a", attempt: 1, step: "pushed" }, { reason: "earlier_step_failed" }, "skipped");
  step(ledger, { itemId: "a", attempt: 1, step: "verdict" }, { verdict: "REJECT", reason_code: "TEST_FAIL" });
  writeOutcome(ledger, { itemId: "a", attempt: 1, verdict: "REJECT", reasonCode: "TEST_FAIL" }, { diff: "-old\n+bad\n", linesChanged: 3 });
  recordEvent(ledger, { runId: NIGHT_1, type: "step_done", itemId: "a", attempt: 1, step: "verdict", detail: "REJECT TEST_FAIL" });

  at("2026-12-01T20:05:00.000Z");
  step(ledger, { itemId: "a", attempt: 2, step: "pr_opened" }, { ok: true, number: 11 });
  step(ledger, { itemId: "a", attempt: 2, step: "sonar_checked" }, { ok: true, newSonarIssues: 0, gateStatus: "OK" });
  writeOutcome(ledger, { itemId: "a", attempt: 2, verdict: "KEEP" }, { diff: XSS_DIFF, linesChanged: 4, prNumber: 11 });
  step(ledger, { itemId: "a", attempt: 0, step: "closeout" }, { status: "kept" });
  setItemStatus(ledger, "a", "kept");

  at("2026-12-01T20:10:00.000Z");
  writeOutcome(ledger, { itemId: "b", attempt: 1, verdict: "KEEP" }, { diff: "+ok\n", linesChanged: 2, prNumber: 12 });
  setItemStatus(ledger, "b", "kept");
  writeOutcome(ledger, { itemId: "c", attempt: 1, verdict: "REJECT", reasonCode: "LINT_FAIL" }, { linesChanged: 5 });
  writeOutcome(ledger, { itemId: "c", attempt: 2, verdict: "REJECT", reasonCode: "LINT_FAIL" }, { linesChanged: 7 });
  setItemStatus(ledger, "c", "rejected");
  recordEvent(ledger, { runId: NIGHT_1, type: "process_exited", detail: { code: 0 } });
}

function seedBench(ledger: Ledger, at: At): void {
  at("2026-12-01T23:00:00.000Z");
  const pairsRun = benchRunId(PAIRS_LABEL);
  createRun(ledger, pairsRun, "test");
  insertSetItems(ledger, "main", ["a"]);
  recordEvent(ledger, { runId: pairsRun, type: "bench_config", detail: { set: "main", lessons: "promoted", repair: 0 } });
  for (const arm of ["with", "without"] as const) {
    const id = copyId("a", PAIRS_LABEL, arm);
    item(ledger, pairsRun, id, "ts:S1", "src/x/a.ts", { benchOf: "a", benchLabel: PAIRS_LABEL, benchArm: arm });
    const kept = arm === "with";
    writeOutcome(ledger, { itemId: id, attempt: 1, verdict: kept ? "KEEP" : "REJECT", reasonCode: kept ? null : "TEST_FAIL" }, { linesChanged: 1 });
  }
  ledger.db.prepare("UPDATE runs SET ended_utc = ? WHERE run_id = ?").run("2026-12-01T23:30:00.000Z", pairsRun);

  at("2026-12-01T23:40:00.000Z");
  const repairRun = benchRunId(REPAIR_LABEL);
  createRun(ledger, repairRun, "test");
  recordEvent(ledger, {
    runId: repairRun,
    type: "bench_config",
    detail: {
      kind: "repair",
      label: REPAIR_LABEL,
      limit: 5,
      sources: [{ itemId: "c", attempt: 1, reason: "LINT_FAIL", rootId: "c", fixSha: "abc123" }],
      excluded: [],
    },
  });
  const copy = repairCopyId("c", REPAIR_LABEL);
  item(ledger, repairRun, copy, "ts:S2", "src/y/c.ts", { benchOf: "c", benchLabel: REPAIR_LABEL, benchArm: "repair" });
  writeOutcome(ledger, { itemId: copy, attempt: 2, verdict: "KEEP" }, { linesChanged: 2 });
  recordEvent(ledger, { runId: repairRun, type: "process_exited", detail: { code: 0 } });
}

function seedNight2(ledger: Ledger, at: At): void {
  at("2026-12-02T20:00:00.000Z");
  createRun(ledger, NIGHT_2, "night");
  recordEvent(ledger, { runId: NIGHT_2, type: "process_started" });
  item(ledger, NIGHT_2, "e", "ts:S3", "lib/e.js");
  step(ledger, { itemId: "e", attempt: 1, step: "claimed" }, { ok: true });
  at("2026-12-02T20:05:00.000Z");
  startStep(ledger, { itemId: "e", attempt: 1, step: "fixed" });
  recordEvent(ledger, { runId: NIGHT_2, type: "step_started", itemId: "e", attempt: 1, step: "fixed" });
  at("2026-12-02T20:10:00.000Z");
  recordEvent(ledger, { runId: NIGHT_2, type: "heartbeat", detail: { queued: 3, inFlightItem: "e", step: "fixed" } });
}

/** Records the second night's exit in a seeded ledger. */
export function exitNight2(path: string): void {
  const ledger = openLedger(path, { now: () => "2026-12-02T20:10:10.000Z" });
  try {
    recordEvent(ledger, { runId: NIGHT_2, type: "process_exited", detail: { code: 0 } });
  } finally {
    closeLedger(ledger);
  }
}
