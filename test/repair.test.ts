import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildFixerPrompt, changedLines, type FixerPromptInput } from "../src/agents/fixer-prompt.js";
import { benchRunId, copyId, readBenchRepair, repairRoundsOf } from "../src/bench/bench.js";
import { buildCheckpoint, buildPairs, formatReport, formatRepair, sumSeconds } from "../src/bench/report.js";
import { configSchema } from "../src/config.js";
import { ATTEMPT_STEPS, type AttemptDeps, type AttemptStepName } from "../src/crew/attempt.js";
import {
  decideNext,
  isRepairable,
  lastOutcomeAttempt,
  previousFixSha,
  REPAIRABLE_REASONS,
  runItemAttempts,
} from "../src/crew/repair.js";
import {
  closeLedger,
  createRun,
  finishStep,
  hasAttemptSteps,
  insertItem,
  insertSetItems,
  listEvents,
  listOutcomes,
  openLedger,
  recordEvent,
  setItemStatus,
  writeOutcome,
  type Ledger,
} from "../src/ledger/db.js";
import { buildFacts, groupAttemptReasons } from "../src/report/facts.js";
import { renderReport } from "../src/report/template.js";

const RUN = "test-r";
const ITEM = "item-1";

let ledger: Ledger;
beforeEach(() => {
  ledger = openLedger(join(mkdtempSync(join(tmpdir(), "dc-repair-")), "l.db"));
  createRun(ledger, RUN, "test");
  insertItem(ledger, { id: ITEM, runId: RUN, ruleKey: "r:S1", file: "a.js" });
});
afterEach(() => closeLedger(ledger));

describe("repairable reasons", () => {
  it("are the check failures the fixer caused", () => {
    expect([...REPAIRABLE_REASONS].sort()).toEqual(
      ["BUILD_FAIL", "GATE_FAILED", "LINT_FAIL", "NEW_SONAR_ISSUES", "SUPPRESSION_ADDED", "TARGET_ISSUE_PRESENT", "TEST_FAIL"],
    );
    for (const code of ["TIRION_NO_CHANGE", "WINDOW_END", "TIRION_TIMEOUT", "INFRA_FAIL", "BUDGET_SPENT", "DIFF_TOO_LARGE", "FILE_OUT_OF_SCOPE", null, undefined]) {
      expect(isRepairable(code)).toBe(false);
    }
  });
});

describe("decideNext", () => {
  const state = { attempt: 1, verdict: "REJECT", reasonCode: "BUILD_FAIL", nextStarted: false };
  const yes = () => true;

  it("repairs a repairable rejection while rounds are left", () => {
    expect(decideNext(state, 1, yes)).toEqual({ kind: "repair", attempt: 2 });
    expect(decideNext({ ...state, attempt: 2 }, 2, yes)).toEqual({ kind: "repair", attempt: 3 });
  });

  it("stops when no round is left, the reason is not repairable, the attempt was kept or it may not start", () => {
    expect(decideNext(state, 0, yes)).toEqual({ kind: "stop" });
    expect(decideNext({ ...state, attempt: 3 }, 2, yes)).toEqual({ kind: "stop" });
    expect(decideNext({ ...state, reasonCode: "TIRION_NO_CHANGE" }, 1, yes)).toEqual({ kind: "stop" });
    expect(decideNext({ ...state, reasonCode: "WINDOW_END" }, 1, yes)).toEqual({ kind: "stop" });
    expect(decideNext({ ...state, verdict: "KEEP", reasonCode: null }, 1, yes)).toEqual({ kind: "stop" });
    expect(decideNext({ ...state, verdict: null, reasonCode: null }, 1, yes)).toEqual({ kind: "stop" });
    expect(decideNext(state, 1, () => false)).toEqual({ kind: "stop" });
  });

  it("replays a next attempt that has started without asking whether one may start", () => {
    const never = () => {
      throw new Error("not asked");
    };
    expect(decideNext({ ...state, verdict: null, nextStarted: true }, 0, never)).toEqual({ kind: "replay", attempt: 2 });
  });
});

interface Script {
  /** Reason code per attempt; null means KEEP. */
  reasons: (string | null)[];
  throwAt?: { attempt: number; step: AttemptStepName; times: number };
}

function scripted(script: Script) {
  const calls: Record<string, number> = {};
  let thrown = 0;
  const deps = {} as AttemptDeps;
  for (const step of ATTEMPT_STEPS) {
    deps[step] = (ctx) => {
      const key = `${step}:${ctx.attempt}`;
      calls[key] = (calls[key] ?? 0) + 1;
      const t = script.throwAt;
      if (t && t.attempt === ctx.attempt && t.step === step && thrown < t.times) {
        thrown++;
        throw new Error("killed");
      }
      if (step === "fixed") return { result: { ok: true, sha: `sha-${ctx.attempt}` } };
      if (step === "verdict") {
        const code = script.reasons[ctx.attempt - 1] ?? null;
        return { result: { verdict: code === null ? "KEEP" : "REJECT", reason_code: code } };
      }
      return { result: { ok: true } };
    };
  }
  return { deps, calls };
}

const run = (deps: AttemptDeps, maxRounds: number, canStartRepair: () => boolean = () => true) =>
  runItemAttempts(ledger, deps, { itemId: ITEM, runId: RUN }, { maxRounds, canStartRepair });

const verdicts = () => listOutcomes(ledger, ITEM).map((o) => [o.attempt, o.verdict, o.reasonCode]);
const repairEvents = () => listEvents(ledger, RUN).filter((e) => e.type === "repair_started");

describe("runItemAttempts", () => {
  it("repairs a BUILD_FAIL once and ends on the kept repair", async () => {
    const { deps, calls } = scripted({ reasons: ["BUILD_FAIL", null] });
    expect(await run(deps, 1)).toBe(2);
    expect(verdicts()).toEqual([[1, "REJECT", "BUILD_FAIL"], [2, "KEEP", null]]);
    expect(calls).toMatchObject({ "fixed:1": 1, "fixed:2": 1 });
    expect(repairEvents()).toMatchObject([{ itemId: ITEM, attempt: 2, detail: { previousAttempt: 1, previousReason: "BUILD_FAIL" } }]);
    expect(previousFixSha(ledger, ITEM, 2)).toBe("sha-1");
    expect(previousFixSha(ledger, ITEM, 1)).toBeNull();
    expect(lastOutcomeAttempt(ledger, ITEM)).toBe(2);
  });

  it.each(["TIRION_NO_CHANGE", "WINDOW_END"])("does not repair %s", async (code) => {
    const { deps, calls } = scripted({ reasons: [code, null] });
    expect(await run(deps, 1)).toBe(1);
    expect(verdicts()).toEqual([[1, "REJECT", code]]);
    expect(calls["claimed:2"]).toBeUndefined();
    expect(repairEvents()).toEqual([]);
  });

  it("keeps one attempt with maxRounds 0", async () => {
    const { deps } = scripted({ reasons: ["BUILD_FAIL", null] });
    expect(await run(deps, 0)).toBe(1);
    expect(hasAttemptSteps(ledger, ITEM, 2)).toBe(false);
    expect(repairEvents()).toEqual([]);
  });

  it("stops after two repairs with maxRounds 2", async () => {
    const { deps, calls } = scripted({ reasons: ["TEST_FAIL", "BUILD_FAIL", "LINT_FAIL", null] });
    expect(await run(deps, 2)).toBe(3);
    expect(verdicts().map((v) => v[2])).toEqual(["TEST_FAIL", "BUILD_FAIL", "LINT_FAIL"]);
    expect(calls["fixed:4"]).toBeUndefined();
    expect(repairEvents().map((e) => e.attempt)).toEqual([2, 3]);
  });

  it("does not start a repair when the window or budget says no", async () => {
    const { deps } = scripted({ reasons: ["BUILD_FAIL", null] });
    expect(await run(deps, 1, () => false)).toBe(1);
  });

  it("resumes after a crash between the first verdict and the repair without relaunching the first fixer", async () => {
    const { deps, calls } = scripted({ reasons: ["BUILD_FAIL", null] });
    await expect(
      run(deps, 1, () => {
        throw new Error("killed");
      }),
    ).rejects.toThrow("killed");
    expect(verdicts()).toEqual([[1, "REJECT", "BUILD_FAIL"]]);
    expect(hasAttemptSteps(ledger, ITEM, 2)).toBe(false);
    expect(await run(deps, 1)).toBe(2);
    expect(calls["fixed:1"]).toBe(1);
    expect(calls["fixed:2"]).toBe(1);
    expect(verdicts()).toEqual([[1, "REJECT", "BUILD_FAIL"], [2, "KEEP", null]]);
  });

  it("replays a half-done repair without repeating its finished steps", async () => {
    const { deps, calls } = scripted({ reasons: ["TEST_FAIL", null], throwAt: { attempt: 2, step: "fixed", times: 1 } });
    await expect(run(deps, 1)).rejects.toThrow();
    // A lowered round count does not abandon a repair that has started.
    expect(await run(deps, 0, () => false)).toBe(2);
    expect(calls).toMatchObject({ "fixed:1": 1, "claimed:2": 1, "worktree:2": 1, "fixed:2": 2, "verdict:2": 1 });
    expect(repairEvents()).toHaveLength(1);
    expect(verdicts().at(-1)).toEqual([2, "KEEP", null]);
  });
});

describe("repair config and flags", () => {
  it("defaults to one round and allows 0 to 2", () => {
    const repair = configSchema.shape.repair;
    expect(repair.parse(undefined)).toEqual({ maxRounds: 1 });
    expect(repair.parse({ maxRounds: 0 })).toEqual({ maxRounds: 0 });
    expect(repair.parse({ maxRounds: 2 })).toEqual({ maxRounds: 2 });
    for (const bad of [3, -1, 1.5]) expect(repair.safeParse({ maxRounds: bad }).success).toBe(false);
  });

  it("maps --repair on and off and falls back to the config", () => {
    expect(repairRoundsOf("on", 0)).toBe(1);
    expect(repairRoundsOf("off", 2)).toBe(0);
    expect(repairRoundsOf(undefined, 2)).toBe(2);
    expect(formatRepair(0)).toBe("off");
    expect(formatRepair(1)).toBe("on (up to 1 round)");
    expect(formatRepair(2)).toBe("on (up to 2 rounds)");
    expect(formatRepair(null)).toBe("n/a");
    expect(sumSeconds([null, 2, 3])).toBe(5);
    expect(sumSeconds([null])).toBeNull();
  });
});

describe("retry section of the fixer prompt", () => {
  const base: FixerPromptInput = {
    item: { rule: "js:S1", file: "a.js" },
    issues: [],
    fileExcerpt: "1 | x",
    ruleName: "Rule",
    limits: { maxFiles: 3, maxLines: 80 },
  };

  it("asks to edit the previous change with the failure and changed lines", () => {
    const p = buildFixerPrompt({
      ...base,
      retry: { failure: "SyntaxError: Unterminated regexp literal", previousDiff: "+const r = /a+;", reasonCode: "BUILD_FAIL" },
    });
    for (const s of [
      "## Previous attempt failed",
      "The project did not build after the change.",
      "Edit your previous change",
      "SonarQube must no longer report the issue",
      "against the original code",
      "SyntaxError: Unterminated regexp literal",
      "+const r = /a+;",
    ]) {
      expect(p).toContain(s);
    }
    expect(buildFixerPrompt({ ...base, retry: { failure: "x", previousDiff: "" } })).toContain("It failed a check.");
  });

  it("keeps hunk headers and changed lines only", () => {
    const diff = ["diff --git a/a.js b/a.js", "index 1..2 100644", "--- a/a.js", "+++ b/a.js", "@@ -1,3 +1,3 @@", " keep", "-old", "+new"].join("\n");
    expect(changedLines(diff)).toBe("@@ -1,3 +1,3 @@\n-old\n+new");
  });
});

describe("final result in reports", () => {
  it("counts items kept after a repair and lists reasons per attempt", () => {
    createRun(ledger, "night-1", "night");
    for (const id of ["a", "b"]) insertItem(ledger, { id, runId: "night-1", ruleKey: "r:S1", file: `${id}.js` });
    writeOutcome(ledger, { itemId: "a", attempt: 1, verdict: "REJECT", reasonCode: "BUILD_FAIL" });
    writeOutcome(ledger, { itemId: "a", attempt: 2, verdict: "KEEP" }, { prNumber: 4 });
    setItemStatus(ledger, "a", "kept");
    writeOutcome(ledger, { itemId: "b", attempt: 1, verdict: "REJECT", reasonCode: "TEST_FAIL" });
    writeOutcome(ledger, { itemId: "b", attempt: 2, verdict: "REJECT", reasonCode: "LINT_FAIL" });
    setItemStatus(ledger, "b", "rejected");
    const facts = buildFacts(ledger, "night-1", "o/r");
    expect(facts).toMatchObject({ itemsTried: 2, itemsKept: 1, itemsRejected: 1, itemsRepaired: 1 });
    expect(facts.rejectedReasons).toMatchObject([{ code: "LINT_FAIL", count: 1 }]);
    expect(facts.attemptReasons).toEqual([
      { attempt: 1, reasons: [{ code: "BUILD_FAIL", count: 1 }, { code: "TEST_FAIL", count: 1 }] },
      { attempt: 2, reasons: [{ code: "KEEP", count: 1 }, { code: "LINT_FAIL", count: 1 }] },
    ]);
    const text = renderReport(facts, null);
    expect(text).toContain("## Repairs");
    expect(text).toContain("Kept after a repair round: 1.");
    expect(text).toContain("- attempt 2: 1 x KEEP, 1 x LINT_FAIL");
    expect(text).toContain("pull/4");
    expect(renderReport({ ...facts, attemptReasons: [] }, null)).toContain("No attempts.");
  });

  it("groups outcome codes by attempt, leaving out closeout rows", () => {
    expect(
      groupAttemptReasons([
        { attempt: 2, verdict: "REJECT", reasonCode: null },
        { attempt: 0, verdict: "KEEP", reasonCode: null },
        { attempt: 1, verdict: "KEEP", reasonCode: null },
      ]),
    ).toEqual([
      { attempt: 1, reasons: [{ code: "KEEP", count: 1 }] },
      { attempt: 2, reasons: [{ code: "UNKNOWN", count: 1 }] },
    ]);
  });

  it("reads bench pairs and attempts from the last attempt of each copy", () => {
    const label = "rep";
    const runId = benchRunId(label);
    createRun(ledger, runId, "test");
    insertItem(ledger, { id: "i0", runId: RUN, ruleKey: "r:S1", file: "a.js" });
    insertSetItems(ledger, "hard", ["i0"]);
    recordEvent(ledger, { runId, type: "bench_config", detail: { set: "hard", lessons: "off", repair: 1 } });
    for (const arm of ["with", "without"] as const) {
      const id = copyId("i0", label, arm);
      insertItem(ledger, { id, runId, ruleKey: "r:S1", file: "a.js", benchOf: "i0", benchLabel: label, benchArm: arm });
      writeOutcome(ledger, { itemId: id, attempt: 1, verdict: "REJECT", reasonCode: "TEST_FAIL" });
      finishStep(ledger, { itemId: id, attempt: 1, step: "fixed" }, "done", null);
    }
    const repaired = copyId("i0", label, "with");
    writeOutcome(ledger, { itemId: repaired, attempt: 2, verdict: "KEEP" });
    finishStep(ledger, { itemId: repaired, attempt: 2, step: "fixed" }, "done", null);
    expect(readBenchRepair(ledger, label)).toBe(1);
    expect(buildPairs(ledger, label)).toMatchObject([
      { itemId: "i0", withResult: { kept: true, reason: null, seconds: 0 }, withoutResult: { kept: false, reason: "TEST_FAIL" } },
    ]);
    const report = buildCheckpoint(ledger, label);
    expect(report.attempts).toEqual({ i0: { with: 2, without: 1 } });
    const text = formatReport(report);
    expect(text).toContain("Repair: on (up to 1 round)");
    expect(text).toContain("| i0 | kept | not kept | - / TEST_FAIL | 0 | 2 / 1 |");
    expect(readBenchRepair(ledger, "missing")).toBeNull();
  });
});
