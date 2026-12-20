import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { runTirion } from "../src/agents/tirion-runner.js";
import { benchRunId, copyId, reserveBenchmark, reserveOrder, runBench } from "../src/bench/bench.js";
import { buildCheckpoint, formatReport } from "../src/bench/report.js";
import type { SonarApi } from "../src/crew/env.js";
import { createRun, getItem, getStep, insertItem, listEvents, listOutcomes, type Ledger } from "../src/ledger/db.js";
import { buildFacts } from "../src/report/facts.js";
import { BRANCH, FILE, ITEM_ID, RULE, git, makeHarness, originalIssue, readCalls, untilLater, type Harness } from "./fakes/crew-harness.js";

beforeAll(() => {
  process.env.GIT_AUTHOR_NAME = "t";
  process.env.GIT_AUTHOR_EMAIL = "t@example.com";
  process.env.GIT_COMMITTER_NAME = "t";
  process.env.GIT_COMMITTER_EMAIL = "t@example.com";
});

const T = 120_000;

/** Fails the build until the fixer has edited the file twice. */
const BUILD_AFTER_TWO_FIXES = `if [ "$(grep -c fixed ${FILE})" -lt 2 ]; then echo "${FILE}: SyntaxError: Unterminated regexp literal"; exit 1; fi`;

const verdicts = (h: Harness) =>
  h.withLedger((l) => listOutcomes(l, ITEM_ID).map((o) => [o.attempt, o.verdict, o.reasonCode]));
const fixSha = (l: Ledger, attempt: number) =>
  (getStep(l, { itemId: ITEM_ID, attempt, step: "fixed" })?.result as { sha: string }).sha;
const calls = (h: Harness, attempt: number) =>
  readCalls(join(h.repoRoot, ".nightshift/results", `${ITEM_ID}-${attempt}.json.calls`));
const prompt = (h: Harness, attempt: number) =>
  readFileSync(join(h.repoRoot, ".nightshift/prompts", `${ITEM_ID}-${attempt}.md`), "utf8");

describe("repair loop in the night run", () => {
  it("repairs a BUILD_FAIL on top of the failed commit and keeps the repair", async () => {
    const h = makeHarness({ buildCmd: BUILD_AFTER_TWO_FIXES });
    expect(await h.run()).toBe(0);
    expect(verdicts(h)).toEqual([[1, "REJECT", "BUILD_FAIL"], [2, "KEEP", null]]);
    h.withLedger((l) => {
      const first = fixSha(l, 1);
      const second = fixSha(l, 2);
      expect(getStep(l, { itemId: ITEM_ID, attempt: 2, step: "worktree" })?.result).toMatchObject({ startSha: first });
      expect(git(h.remote, "rev-parse", `${second}^`).trim()).toBe(first);
      expect(h.remoteBranchSha(BRANCH)).toBe(second);
      expect(getStep(l, { itemId: ITEM_ID, attempt: 2, step: "memory" })).toBeUndefined();
      expect(getItem(l, ITEM_ID)?.status).toBe("kept");
      expect(listEvents(l, "test-1").filter((e) => e.type === "repair_started")).toMatchObject([
        { itemId: ITEM_ID, attempt: 2, detail: { previousReason: "BUILD_FAIL" } },
      ]);
      const facts = buildFacts(l, "test-1", "o/r");
      expect(facts).toMatchObject({ itemsKept: 1, itemsRepaired: 1 });
    });
    const text = prompt(h, 2);
    for (const s of ["## Previous attempt failed", "The project did not build", "Unterminated regexp literal", "+// fixed"]) {
      expect(text).toContain(s);
    }
    expect(prompt(h, 1)).not.toContain("Previous attempt failed");
    expect(h.prs).toHaveLength(1);
    expect(h.prs[0]).toMatchObject({ state: "open", head: BRANCH });
    expect([calls(h, 1), calls(h, 2)]).toEqual([1, 1]);
  }, T);

  it("reuses the first PR and branch when SonarQube rejects the first push", async () => {
    const h = makeHarness();
    let analyses = 0;
    h.sonar.pullRequestNewIssues = async () =>
      analyses++ === 0 ? [{ ...originalIssue, key: "N1", rule: "javascript:S2", line: 40, message: "Remove this useless assignment" }] : [];
    expect(await h.run()).toBe(0);
    expect(verdicts(h)).toEqual([[1, "REJECT", "NEW_SONAR_ISSUES"], [2, "KEEP", null]]);
    expect(h.calls.filter((c) => c === "open")).toHaveLength(1);
    expect(h.calls).not.toContain("close");
    expect(h.prs).toHaveLength(1);
    expect(h.prs[0]).toMatchObject({ state: "open", labels: ["debt-crew"] });
    h.withLedger((l) => {
      expect(getStep(l, { itemId: ITEM_ID, attempt: 2, step: "pr_opened" })?.result).toMatchObject({ number: 1 });
      expect(getStep(l, { itemId: ITEM_ID, attempt: 2, step: "pushed" })?.result).toMatchObject({ sha: fixSha(l, 2) });
      expect(h.remoteBranchSha(BRANCH)).toBe(fixSha(l, 2));
    });
    expect(prompt(h, 2)).toContain("javascript:S2: Remove this useless assignment");
  }, T);

  it("keeps one attempt with repair.maxRounds 0", async () => {
    const h = makeHarness({ testCmd: "echo boom; exit 1", repairRounds: 0 });
    expect(await h.run()).toBe(0);
    expect(verdicts(h)).toEqual([[1, "REJECT", "TEST_FAIL"]]);
    expect(calls(h, 2)).toBe(0);
    h.withLedger((l) => expect(getItem(l, ITEM_ID)?.status).toBe("rejected"));
  }, T);

  it("stops after two repairs with repair.maxRounds 2 and closes the item out", async () => {
    const h = makeHarness({ testCmd: "echo boom; exit 1", repairRounds: 2 });
    expect(await h.run()).toBe(0);
    expect(verdicts(h)).toEqual([[1, "REJECT", "TEST_FAIL"], [2, "REJECT", "TEST_FAIL"], [3, "REJECT", "TEST_FAIL"]]);
    expect([calls(h, 1), calls(h, 2), calls(h, 3), calls(h, 4)]).toEqual([1, 1, 1, 0]);
    h.withLedger((l) => expect(getItem(l, ITEM_ID)?.status).toBe("rejected"));
  }, T);

  it("resumes a crashed repair without launching the first fixer again", async () => {
    const h = makeHarness({ buildCmd: BUILD_AFTER_TWO_FIXES });
    let launches = 0;
    h.crew.runTirion = async (opts) => {
      launches++;
      if (launches === 2) throw new Error("killed");
      return runTirion(opts);
    };
    expect(await h.run()).toBe(1);
    expect(verdicts(h)).toEqual([[1, "REJECT", "BUILD_FAIL"]]);
    delete h.crew.runTirion;
    expect(await h.run()).toBe(0);
    expect(verdicts(h)).toEqual([[1, "REJECT", "BUILD_FAIL"], [2, "KEEP", null]]);
    expect([calls(h, 1), calls(h, 2)]).toEqual([1, 1]);
    h.withLedger((l) => {
      expect(getItem(l, ITEM_ID)?.status).toBe("kept");
      expect(git(h.remote, "rev-parse", `${fixSha(l, 2)}^`).trim()).toBe(fixSha(l, 1));
    });
  }, T);
});

describe("bench --repair", () => {
  function seeded(): Harness {
    const h = makeHarness({ testCmd: "echo boom; exit 1" });
    mkdirSync(join(h.repoRoot, ".nightshift"), { recursive: true });
    const sha = git(h.remote, "rev-parse", "refs/heads/main").trim();
    h.withLedger((l) => {
      createRun(l, "night-seed", "night");
      for (const id of ["a", "b"]) {
        insertItem(l, { id, runId: "night-seed", ruleKey: RULE, file: FILE, issueKeys: ["K1"], baseSha: sha, severity: "MAJOR" });
      }
      reserveBenchmark(l, RULE, 1);
    });
    return h;
  }

  function bench(h: Harness, label: string, extra: string[]) {
    const sonar: SonarApi = {
      ...h.sonar,
      async pullRequestAnalysis(_key, number) {
        const pr = h.prs.find((p) => p.number === number);
        const sha = pr ? h.remoteBranchSha(pr.head) : null;
        return sha === null ? null : { commitSha: sha, analysisDate: "", gateStatus: "OK" };
      },
    };
    return runBench({
      argv: ["--config", h.configPath, "--label", label, "--until", untilLater(h.crew.nowMs as () => number), ...extra],
      env: h.env,
      repoRoot: h.repoRoot,
      clients: { github: h.github, sonar },
      crew: h.crew,
      listProcesses: async () => "",
      out: () => {},
    });
  }

  it("uses one attempt per arm with --repair off and two with --repair on", async () => {
    const h = seeded();
    const item = h.withLedger((l) => reserveBenchmark(l, RULE, 1).ids[0]!);
    expect(item).toBe(reserveOrder(["a", "b"])[0]);

    expect(await bench(h, "off", ["--repair", "off"])).toBe(0);
    h.withLedger((l) => {
      for (const arm of ["with", "without"] as const) {
        expect(listOutcomes(l, copyId(item, "off", arm)).map((o) => o.attempt)).toEqual([1]);
      }
      expect(listEvents(l, benchRunId("off")).find((e) => e.type === "bench_config")?.detail).toMatchObject({ repair: 0 });
      const text = formatReport(buildCheckpoint(l, "off"));
      expect(text).toContain("Repair: off");
      expect(text).toContain("| 1 / 1 |");
    });

    expect(await bench(h, "on", ["--repair", "on"])).toBe(0);
    h.withLedger((l) => {
      for (const arm of ["with", "without"] as const) {
        expect(listOutcomes(l, copyId(item, "on", arm)).map((o) => o.attempt)).toEqual([1, 2]);
      }
      const text = formatReport(buildCheckpoint(l, "on"));
      expect(text).toContain("Repair: on (up to 1 round)");
      expect(text).toContain("| 2 / 2 |");
    });

    expect(await bench(h, "bad", ["--repair", "maybe"])).toBe(78);
  }, T);
});
