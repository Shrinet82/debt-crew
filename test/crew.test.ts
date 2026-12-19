import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createRealDeps, FixerMisconfiguredError } from "../src/crew/steps.js";
import type { StepContext } from "../src/crew/attempt.js";
import { getItem, getStep, listEvents, listOutcomes, listSteps } from "../src/ledger/db.js";
import {
  BRANCH,
  FILE,
  ITEM_ID,
  git,
  makeHarness,
  originalIssue,
  readCalls,
  type Harness,
} from "./fakes/crew-harness.js";

beforeAll(() => {
  process.env.GIT_AUTHOR_NAME = "t";
  process.env.GIT_AUTHOR_EMAIL = "t@example.com";
  process.env.GIT_COMMITTER_NAME = "t";
  process.env.GIT_COMMITTER_EMAIL = "t@example.com";
});

const T = 90_000;

function outcome(h: Harness) {
  return h.withLedger((l) => listOutcomes(l, ITEM_ID)[0]);
}

describe("one item through the pipeline", () => {
  it("keeps a clean fix, labels the PR and removes the worktree", async () => {
    const h = makeHarness();
    expect(await h.run()).toBe(0);
    expect(outcome(h)).toMatchObject({ verdict: "KEEP", reasonCode: null });
    expect(h.prs).toHaveLength(1);
    expect(h.prs[0]).toMatchObject({ state: "open", labels: ["debt-crew"] });
    expect(h.remoteBranchSha(BRANCH)).not.toBeNull();
    expect(existsSync(join(h.workDir, "worktrees", ITEM_ID))).toBe(false);
    h.withLedger((l) => {
      expect(getItem(l, ITEM_ID)?.status).toBe("kept");
      const types = listEvents(l, "test-1").map((e) => e.type);
      expect(types[0]).toBe("process_started");
      expect(types.at(-1)).toBe("process_exited");
      expect(types).toContain("model_usage");
      expect(types).toContain("deps_installed");
      expect(listSteps(l, ITEM_ID, 1).map((s) => s.step)).toHaveLength(8);
    });
    expect(readCalls(join(h.repoRoot, ".nightshift/results", `${ITEM_ID}-1.json.calls`))).toBe(1);
  }, T);

  it("rejects a failing test command without pushing", async () => {
    const h = makeHarness({ testCmd: "echo boom; exit 1" });
    expect(await h.run()).toBe(0);
    expect(outcome(h)).toMatchObject({ verdict: "REJECT", reasonCode: "TEST_FAIL" });
    expect(h.remoteBranchSha(BRANCH)).toBeNull();
    expect(h.prs).toHaveLength(0);
    expect(h.calls).toEqual([]);
    h.withLedger((l) => {
      expect(getStep(l, { itemId: ITEM_ID, attempt: 1, step: "pushed" })?.status).toBe("skipped");
      expect(getItem(l, ITEM_ID)?.status).toBe("rejected");
    });
  }, T);

  it("rejects when Sonar reports a new issue and cleans up the PR", async () => {
    const h = makeHarness({
      prIssues: [{ ...originalIssue, key: "N1", rule: "javascript:S2", line: 40 }],
    });
    await h.run();
    expect(outcome(h)).toMatchObject({ verdict: "REJECT", reasonCode: "NEW_SONAR_ISSUES" });
    expect(h.prs[0]).toMatchObject({ state: "closed" });
    expect(h.prs[0]?.labels).toContain("debt-crew-rejected");
    expect(h.remoteBranchSha(BRANCH)).toBeNull();
  }, T);

  it("keeps the messages of new issues, leaving out the original issue", async () => {
    const h = makeHarness({
      prIssues: [
        { ...originalIssue, key: "N1", rule: "javascript:S2", line: 40, message: "fresh" },
        { ...originalIssue, key: "N2", line: 6 },
      ],
    });
    await h.run();
    const result = h.withLedger((l) => getStep(l, { itemId: ITEM_ID, attempt: 1, step: "sonar_checked" })?.result);
    expect(result).toMatchObject({
      newSonarIssues: 1,
      targetIssuesPresent: 1,
      newIssues: [{ rule: "javascript:S2", message: "fresh", line: 40 }],
    });
  }, T);

  it("rejects when the target issue is still present within 3 lines", async () => {
    const h = makeHarness({ prIssues: [{ ...originalIssue, key: "N2", line: 7 }] });
    await h.run();
    expect(outcome(h)).toMatchObject({ verdict: "REJECT", reasonCode: "TARGET_ISSUE_PRESENT" });
  }, T);

  it("rejects with SONAR_TIMEOUT when no analysis arrives before the deadline", async () => {
    const h = makeHarness({ neverAnalysed: true });
    await h.run();
    expect(outcome(h)).toMatchObject({ verdict: "REJECT", reasonCode: "SONAR_TIMEOUT" });
    expect(h.prs[0]?.state).toBe("closed");
  }, T);

  it("rejects with BRANCH_DIVERGED and opens no PR", async () => {
    const h = makeHarness({ divergeRemote: true });
    await h.run();
    expect(outcome(h)).toMatchObject({ verdict: "REJECT", reasonCode: "BRANCH_DIVERGED" });
    expect(h.prs).toHaveLength(0);
  }, T);

  it("is safe to run again after completion", async () => {
    const h = makeHarness();
    await h.run();
    expect(await h.run()).toBe(0);
    expect(h.prs).toHaveLength(1);
    expect(h.withLedger((l) => listOutcomes(l, ITEM_ID))).toHaveLength(1);
  }, T);

  it("reports a config error with exit 78", async () => {
    const h = makeHarness();
    const out: string[] = [];
    const { runNight } = await import("../src/night.js");
    const code = await runNight({
      argv: ["--config", h.configPath, "--run-id", "test-9"],
      env: { HOME: h.root },
      repoRoot: h.repoRoot,
      out: (t) => out.push(t),
    });
    expect(code).toBe(78);
    expect(out.join("")).toContain("GITHUB_TOKEN");
    expect(h.withLedger((l) => listEvents(l, "test-9").map((e) => e.type))).toEqual(["process_exited"]);
  }, T);
});

describe("fixer step", () => {
  async function setup(runTirion: NonNullable<Parameters<typeof createRealDeps>[0]["runTirion"]>) {
    const h = makeHarness();
    // Drive preparation and scouting through a run that stops before any item.
    await h.run(["--max-items", "0"]);
    const deps = createRealDeps({
      config: loadConfig(h.configPath, h.env),
      repoRoot: h.repoRoot,
      dataDir: join(h.repoRoot, ".nightshift"),
      workDir: h.workDir,
      github: h.github,
      sonar: h.sonar,
      ...h.crew,
      runTirion,
    });
    return { h, deps };
  }

  function context(h: Harness, ledger: StepContext["ledger"]): StepContext {
    return {
      itemId: ITEM_ID,
      attempt: 1,
      ledger,
      runId: "test-1",
      prior: (step) => getStep(ledger, { itemId: ITEM_ID, attempt: 1, step })?.result ?? null,
    };
  }

  it("does not call Tirion again once its commit exists", async () => {
    let runs = 0;
    const { h, deps } = await setup(async (opts) => {
      runs++;
      const { appendFileSync } = await import("node:fs");
      appendFileSync(join(opts.worktree, FILE), "// edit\n");
      return { exitCode: 0, signal: null, elapsedMs: 1, result: { final_text: "done" } };
    });
    await h.withLedgerAsync(async (l) => {
      const ctx = context(h, l);
      await deps.claimed(ctx);
      await deps.worktree(ctx);
      const first = await deps.fixed(ctx);
      const second = await deps.fixed(ctx);
      expect(first.result).toMatchObject({ ok: true });
      expect(second.result).toMatchObject({ ok: true, sha: (first.result as { sha: string }).sha });
      expect(runs).toBe(1);
      const sha = git(join(h.workDir, "worktrees", ITEM_ID), "log", "-1", "--format=%B");
      expect(sha).toContain(`fix(${FILE}): javascript:S1 (debt-crew)`);
      expect(sha).toContain(`Debt-Crew-Item: ${ITEM_ID}`);
    });
  }, T);

  it("retries once on exit 75, then treats a second 75 as TIRION_FAILED", async () => {
    let runs = 0;
    const { h, deps } = await setup(async () => {
      runs++;
      return { exitCode: 75, signal: null, elapsedMs: 1, result: null };
    });
    await h.withLedgerAsync(async (l) => {
      const ctx = context(h, l);
      await deps.claimed(ctx);
      await deps.worktree(ctx);
      const out = await deps.fixed(ctx);
      expect(out.result).toEqual({ ok: false, reasonCode: "TIRION_FAILED" });
      expect(runs).toBe(2);
    });
  }, T);

  it("ends with TIRION_NO_CHANGE when nothing changed", async () => {
    const { h, deps } = await setup(async () => ({ exitCode: 0, signal: null, elapsedMs: 1, result: null }));
    await h.withLedgerAsync(async (l) => {
      const ctx = context(h, l);
      await deps.claimed(ctx);
      await deps.worktree(ctx);
      expect((await deps.fixed(ctx)).result).toEqual({ ok: false, reasonCode: "TIRION_NO_CHANGE" });
    });
  }, T);

  it("throws FixerMisconfiguredError on exit 127", async () => {
    const { h, deps } = await setup(async () => ({ exitCode: 127, signal: null, elapsedMs: 1, result: null }));
    await h.withLedgerAsync(async (l) => {
      const ctx = context(h, l);
      await deps.claimed(ctx);
      await deps.worktree(ctx);
      await expect(deps.fixed(ctx)).rejects.toBeInstanceOf(FixerMisconfiguredError);
    });
  }, T);
});
