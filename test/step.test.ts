import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ATTEMPT_STEPS, isNotOk, runAttempt, shouldSkipOnEntry } from "../src/crew/attempt.js";
import { crashHook, runStep } from "../src/crew/step.js";
import {
  closeLedger,
  createRun,
  getStep,
  insertItem,
  listEvents,
  listOutcomes,
  listSteps,
  openLedger,
  type Ledger,
} from "../src/ledger/db.js";
import { countSideEffects, makeFakeDeps } from "./fakes/attempt-deps.js";

describe("runStep", () => {
  let dir: string;
  let ledger: Ledger;
  const key = { itemId: "i1", attempt: 1, step: "fixed", runId: "r1" };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "step-"));
    ledger = openLedger(join(dir, "l.db"));
  });

  afterEach(() => {
    closeLedger(ledger);
    rmSync(dir, { recursive: true, force: true });
  });

  it("runs fn once and returns the stored result on repeat", async () => {
    const fn = vi.fn(() => ({ result: { ok: true } }));
    expect(await runStep(ledger, key, fn)).toEqual({ ok: true });
    expect(await runStep(ledger, key, fn)).toEqual({ ok: true });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(listEvents(ledger, "r1").map((e) => e.type)).toEqual(["skipped_done"]);
  });

  it("stores skipped results and does not rerun them", async () => {
    const fn = vi.fn(() => ({ status: "skipped" as const, result: { why: "x" } }));
    await runStep(ledger, key, fn);
    await runStep(ledger, key, fn);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(getStep(ledger, key)!.status).toBe("skipped");
  });

  it("reruns a step left running or interrupted", async () => {
    const fn = vi.fn(() => ({ result: 1 }));
    await expect(
      runStep(ledger, key, () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(getStep(ledger, key)!.status).toBe("running");
    await runStep(ledger, key, fn);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(getStep(ledger, key)!.status).toBe("done");
  });

  it("crashHook only kills on an exact match", () => {
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    crashHook("fixed", "before", { DEBT_CREW_CRASH_AT: "fixed:after_side_effect" });
    crashHook("fixed", "before", {});
    expect(kill).not.toHaveBeenCalled();
    crashHook("fixed", "before", { DEBT_CREW_CRASH_AT: "fixed:before" });
    expect(kill).toHaveBeenCalledWith(process.pid, "SIGKILL");
    kill.mockRestore();
  });
});

describe("attempt workflow", () => {
  let dir: string;
  let ledger: Ledger;
  const target = { itemId: "item-1", attempt: 1 };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "attempt-"));
    ledger = openLedger(join(dir, "l.db"));
    createRun(ledger, "run-1", "test");
    insertItem(ledger, { id: "item-1", runId: "run-1", ruleKey: "k", file: "f" });
  });

  afterEach(() => {
    closeLedger(ledger);
    rmSync(dir, { recursive: true, force: true });
  });

  it("runs all eight steps once and a second run repeats nothing", async () => {
    const deps = makeFakeDeps({ dir });
    const first = await runAttempt(ledger, deps, target);
    expect(first.status).toBe("succeeded");
    await runAttempt(ledger, deps, target);
    for (const step of ATTEMPT_STEPS) expect(countSideEffects(dir, step)).toBe(1);
    expect(listSteps(ledger, "item-1", 1).map((s) => s.step)).toEqual([...ATTEMPT_STEPS]);
    expect(listOutcomes(ledger, "item-1")).toHaveLength(1);
    expect(listEvents(ledger, "run-1").filter((e) => e.type === "skipped_done")).toHaveLength(8);
  });

  it("skips later steps when fixed fails", async () => {
    const deps = makeFakeDeps({ dir, failAt: "fixed" });
    await runAttempt(ledger, deps, target);
    for (const step of ["local_checks", "pushed", "pr_opened", "sonar_checked"] as const) {
      expect(getStep(ledger, { ...target, step })!.status).toBe("skipped");
      expect(countSideEffects(dir, step)).toBe(0);
    }
    expect(countSideEffects(dir, "verdict")).toBe(1);
    expect(listOutcomes(ledger, "item-1")[0]).toMatchObject({ verdict: "rejected" });
  });

  it("skips later steps when local_checks fails", async () => {
    await runAttempt(ledger, makeFakeDeps({ dir, failAt: "local_checks" }), target);
    expect(countSideEffects(dir, "local_checks")).toBe(1);
    expect(countSideEffects(dir, "pushed")).toBe(0);
  });

  it("defaults the verdict to rejected when the result has no verdict", async () => {
    const deps = makeFakeDeps({ dir });
    deps.verdict = () => ({ result: "weird" });
    await runAttempt(ledger, deps, target);
    expect(listOutcomes(ledger, "item-1")[0]).toMatchObject({ verdict: "rejected", reasonCode: null });
  });

  it("fails the run when a step function throws", async () => {
    const deps = makeFakeDeps({ dir });
    deps.worktree = () => {
      throw new Error("no worktree");
    };
    await expect(runAttempt(ledger, deps, target)).rejects.toThrow();
    expect(getStep(ledger, { ...target, step: "worktree" })!.status).toBe("running");
  });

  it("isNotOk and shouldSkipOnEntry handle odd values", () => {
    expect(isNotOk(null)).toBe(false);
    expect(isNotOk([1])).toBe(false);
    expect(isNotOk({ ok: false })).toBe(true);
    const ctx = { ...target, ledger, runId: null, prior: () => ({ ok: false }) };
    expect(shouldSkipOnEntry("claimed", ctx)).toBe(false);
    expect(shouldSkipOnEntry("fixed", ctx)).toBe(true);
    expect(shouldSkipOnEntry("verdict", ctx)).toBe(true);
    expect(shouldSkipOnEntry("pushed", ctx)).toBe(true);
  });
});
