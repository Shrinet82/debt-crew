import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { runTirion } from "../src/agents/tirion-runner.js";
import { benchRunId, runBench } from "../src/bench/bench.js";
import { repairCopyId, runRepairReplay } from "../src/bench/repair-replay.js";
import { buildRepairReport, formatRepairReport } from "../src/bench/repair-report.js";
import type { SonarApi } from "../src/crew/env.js";
import {
  copyAttemptSteps,
  finishStep,
  getItem,
  getStep,
  insertItem,
  listEvents,
  listOutcomes,
  writeOutcome,
  type Ledger,
} from "../src/ledger/db.js";
import { FILE, ITEM_ID, RULE, git, makeHarness, readCalls, untilLater, type Harness } from "./fakes/crew-harness.js";

beforeAll(() => {
  process.env.GIT_AUTHOR_NAME = "t";
  process.env.GIT_AUTHOR_EMAIL = "t@example.com";
  process.env.GIT_COMMITTER_NAME = "t";
  process.env.GIT_COMMITTER_EMAIL = "t@example.com";
});

const T = 180_000;

/** Fails the build until the fixer has edited the file twice. */
const BUILD_AFTER_TWO_FIXES = `if [ "$(grep -c fixed ${FILE})" -lt 2 ]; then echo "${FILE}: SyntaxError: Unterminated regexp literal"; exit 1; fi`;

const BENCH_COPY = `${ITEM_ID}-b-with`;
const GONE = "zz-gone";

/** A night with no repair leaves one BUILD_FAIL first attempt with a real fix commit in the target repo. */
async function nightWithFailure(): Promise<Harness> {
  const h = makeHarness({ buildCmd: BUILD_AFTER_TWO_FIXES, repairRounds: 0 });
  expect(await h.run()).toBe(0);
  h.withLedger((l) => expect(listOutcomes(l, ITEM_ID)).toMatchObject([{ attempt: 1, verdict: "REJECT", reasonCode: "BUILD_FAIL" }]));
  return h;
}

/** Adds a bench copy of the night item with the same failed attempt, and a live item whose commit is gone. */
function addSources(h: Harness): void {
  h.withLedger((l) => {
    const item = getItem(l, ITEM_ID)!;
    insertItem(l, { ...item, id: BENCH_COPY, benchOf: ITEM_ID, benchLabel: "b", benchArm: "with" });
    copyAttemptSteps(l, { itemId: ITEM_ID, attempt: 1 }, { itemId: BENCH_COPY, attempt: 1 });
    writeOutcome(l, { itemId: BENCH_COPY, attempt: 1, verdict: "REJECT", reasonCode: "BUILD_FAIL" });
    insertItem(l, { ...item, id: GONE });
    finishStep(l, { itemId: GONE, attempt: 1, step: "fixed" }, "done", { ok: true, sha: "0".repeat(40) });
    writeOutcome(l, { itemId: GONE, attempt: 1, verdict: "REJECT", reasonCode: "TEST_FAIL" });
  });
}

function prHeadSonar(h: Harness): SonarApi {
  return {
    ...h.sonar,
    async pullRequestAnalysis(_key, number) {
      const pr = h.prs.find((p) => p.number === number);
      const sha = pr ? h.remoteBranchSha(pr.head) : null;
      return sha === null ? null : { commitSha: sha, analysisDate: "", gateStatus: "OK" };
    },
  };
}

function replay(h: Harness, label: string, extra: string[] = [], sonar: SonarApi = prHeadSonar(h)) {
  return runRepairReplay({
    argv: ["--config", h.configPath, "--label", label, ...(extra.includes("--until") ? [] : ["--until", untilLater(h.crew.nowMs as () => number)]), ...extra],
    env: h.env,
    repoRoot: h.repoRoot,
    clients: { github: h.github, sonar },
    crew: h.crew,
    listProcesses: async () => "",
    out: () => {},
  });
}

const fixSha = (l: Ledger, itemId: string, attempt: number) =>
  (getStep(l, { itemId, attempt, step: "fixed" })?.result as { sha: string }).sha;
const calls = (h: Harness, itemId: string, attempt: number) =>
  readCalls(join(h.repoRoot, ".nightshift/results", `${itemId}-${attempt}.json.calls`));
const prompt = (h: Harness, itemId: string, attempt: number) =>
  readFileSync(join(h.repoRoot, ".nightshift/prompts", `${itemId}-${attempt}.md`), "utf8");

describe("bench:repair", () => {
  it("replays one repair round from the source fix commit, reports it and cleans up", async () => {
    const h = await nightWithFailure();
    addSources(h);
    const copy = repairCopyId(ITEM_ID, "r1");
    const benchCopy = repairCopyId(BENCH_COPY, "r1");

    expect(await replay(h, "r1")).toBe(0);
    h.withLedger((l) => {
      const source = fixSha(l, ITEM_ID, 1);
      expect(getItem(l, copy)).toMatchObject({ benchOf: ITEM_ID, benchLabel: "r1", benchArm: "repair", status: "kept" });
      expect(getItem(l, benchCopy)).toMatchObject({ benchOf: ITEM_ID, benchArm: "repair", status: "kept" });
      expect(getItem(l, repairCopyId(GONE, "r1"))).toBeUndefined();
      expect(listOutcomes(l, copy).map((o) => [o.attempt, o.verdict, o.reasonCode])).toEqual([
        [1, "REJECT", "BUILD_FAIL"],
        [2, "KEEP", null],
      ]);
      expect(fixSha(l, copy, 1)).toBe(source);
      expect(getStep(l, { itemId: copy, attempt: 1, step: "worktree" })?.result).toMatchObject({ path: join(h.workDir, "worktrees", copy) });
      expect(getStep(l, { itemId: copy, attempt: 2, step: "worktree" })?.result).toMatchObject({ startSha: source });
      expect(git(join(h.workDir, "target"), "rev-parse", `${fixSha(l, copy, 2)}^`).trim()).toBe(source);
      expect(getStep(l, { itemId: copy, attempt: 2, step: "memory" })).toBeUndefined();
      const events = listEvents(l, benchRunId("r1"));
      expect(events.filter((e) => e.type === "bench_config")).toMatchObject([
        { detail: { kind: "repair", label: "r1", corpus: 2 } },
      ]);
      expect(events.filter((e) => e.type === "repair_started").map((e) => [e.itemId, e.attempt])).toEqual([
        [copy, 2],
        [benchCopy, 2],
      ]);
      const report = buildRepairReport(l, "r1");
      expect(report.overall).toMatchObject({ n: 2, repaired: 2 });
      expect(report.excluded[0]).toEqual({ why: "missing_commit", items: [GONE] });
      const text = formatRepairReport(report);
      expect(text).toContain(`| ${ITEM_ID} | BUILD_FAIL | KEEP | - |`);
      expect(text).toContain("- missing commit: 1 (zz-gone)");
    });
    for (const s of ["## Previous attempt failed", "Unterminated regexp literal", "+// fixed"]) {
      expect(prompt(h, copy, 2)).toContain(s);
    }
    expect([calls(h, ITEM_ID, 1), calls(h, copy, 1), calls(h, copy, 2), calls(h, benchCopy, 2)]).toEqual([1, 0, 1, 1]);

    const copyPrs = h.prs.filter((p) => p.head === `debt-crew/${copy}` || p.head === `debt-crew/${benchCopy}`);
    expect(copyPrs).toHaveLength(2);
    for (const pr of copyPrs) expect(pr).toMatchObject({ state: "closed", labels: ["debt-crew-bench"] });
    expect(h.remoteBranchSha(`debt-crew/${copy}`)).toBeNull();
    expect(h.remoteBranchSha(`debt-crew/${benchCopy}`)).toBeNull();

    expect(await replay(h, "r1")).toBe(78);
  }, T);

  it("resumes after a crash without replaying finished sources", async () => {
    const h = await nightWithFailure();
    addSources(h);
    const copy = repairCopyId(ITEM_ID, "r2");
    const benchCopy = repairCopyId(BENCH_COPY, "r2");
    let launches = 0;
    h.crew.runTirion = async (opts) => {
      launches++;
      if (launches === 2) throw new Error("killed");
      return runTirion(opts);
    };
    expect(await replay(h, "r2", ["--limit", "2"])).toBe(1);
    h.withLedger((l) => {
      expect(getItem(l, copy)?.status).toBe("kept");
      expect(listOutcomes(l, benchCopy).map((o) => o.attempt)).toEqual([1]);
    });
    delete h.crew.runTirion;
    expect(await replay(h, "r2")).toBe(0);
    expect([calls(h, copy, 2), calls(h, benchCopy, 2)]).toEqual([1, 1]);
    h.withLedger((l) => {
      expect(listOutcomes(l, benchCopy).map((o) => [o.attempt, o.verdict])).toEqual([[1, "REJECT"], [2, "KEEP"]]);
      const events = listEvents(l, benchRunId("r2"));
      expect(events.filter((e) => e.type === "bench_config")).toHaveLength(1);
      expect(events.filter((e) => e.type === "repair_seeded")).toHaveLength(2);
      expect(buildRepairReport(l, "r2")).toMatchObject({ limit: 2, overall: { n: 2, repaired: 2 } });
    });
  }, T);

  it("counts a replay SonarQube never analysed as a run error", async () => {
    const h = await nightWithFailure();
    addSources(h);
    const sonar = prHeadSonar(h);
    const analysed = sonar.pullRequestAnalysis.bind(sonar);
    sonar.pullRequestAnalysis = async (key, number) =>
      h.prs.find((p) => p.number === number)?.head === `debt-crew/${repairCopyId(ITEM_ID, "r3")}` ? null : analysed(key, number);
    expect(await replay(h, "r3", [], sonar)).toBe(0);
    h.withLedger((l) => {
      const report = buildRepairReport(l, "r3");
      expect(report.overall).toMatchObject({ n: 1, repaired: 1 });
      expect(report.excluded[1]).toEqual({ why: "run_error", items: [ITEM_ID] });
      expect(getItem(l, repairCopyId(ITEM_ID, "r3"))?.status).toBe("rejected");
    });
  }, T);

  it("excludes sources it had no window left for", async () => {
    const h = await nightWithFailure();
    const soon = new Date((h.crew.nowMs as () => number)() + 330 * 60_000 + 2 * 60_000);
    const until = `${String(soon.getUTCHours()).padStart(2, "0")}:${String(soon.getUTCMinutes()).padStart(2, "0")}`;
    expect(await replay(h, "r5", ["--until", until])).toBe(0);
    h.withLedger((l) => {
      expect(getItem(l, repairCopyId(ITEM_ID, "r5"))).toBeUndefined();
      expect(buildRepairReport(l, "r5")).toMatchObject({
        corpus: 1,
        overall: { n: 0 },
        excluded: [{ items: [] }, { items: [] }, { why: "window_end", items: [ITEM_ID] }],
      });
    });
  }, T);

  it("rejects bad flags and labels of the other bench kind", async () => {
    const h = await nightWithFailure();
    expect(await replay(h, "Bad")).toBe(78);
    expect(await replay(h, "x", ["--limit", "0"])).toBe(78);
    expect(await replay(h, "r4", ["--limit", "1"])).toBe(0);
    const pairs = await runBench({
      argv: ["--config", h.configPath, "--label", "r4"],
      env: h.env,
      repoRoot: h.repoRoot,
      clients: { github: h.github, sonar: h.sonar },
      crew: h.crew,
      out: () => {},
    });
    expect(pairs).toBe(78);
    h.withLedger((l) => {
      l.db.prepare("INSERT INTO runs (run_id, kind, started_utc) VALUES (?, 'test', '')").run(benchRunId("p"));
      l.db.prepare("INSERT INTO events (ts_utc, run_id, type, detail) VALUES ('', ?, 'bench_config', '{\"set\":\"main\"}')").run(benchRunId("p"));
    });
    expect(await replay(h, "p")).toBe(78);
    h.withLedger((l) => expect(RULE).toBe(getItem(l, ITEM_ID)?.ruleKey));
  }, T);
});
