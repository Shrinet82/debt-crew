import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { listCycles, outcomeText, verdictSentence, type Cycle } from "../src/adapt/cycles.js";
import { effectiveHint } from "../src/adapt/effective.js";
import { pickTestItems, runImprove, trainItemsOf } from "../src/adapt/improve.js";
import type { AskWriter } from "../src/adapt/writer.js";
import { runChatTool } from "../src/agents/crew-chat.js";
import { HINTS } from "../src/agents/hints.js";
import type { runTirion } from "../src/agents/tirion-runner.js";
import { reserveBenchmark } from "../src/bench/bench.js";
import { buildCheckpoint } from "../src/bench/report.js";
import type { SonarIssue } from "../src/clients/sonar.js";
import type { SonarApi } from "../src/crew/env.js";
import { adaptPage } from "../src/dashboard/adapt-page.js";
import {
  createRun,
  insertItem,
  listAdaptations,
  listEvents,
  listSetItems,
  recordAdaptation,
  setItemStatus,
  writeOutcome,
  type Ledger,
} from "../src/ledger/db.js";
import { IMPROVE_UNIT, systemdStep, type StepsContext, type StepsDeps } from "../src/setup/finish.js";
import { FILE, git, makeHarness, originalIssue, type Harness } from "./fakes/crew-harness.js";

const GOOD =
  "Before editing, read the whole function around the finding, then make the smallest change that removes the issue while every input still produces the same output as before.";
const TEST_ITEMS = 15;

beforeAll(() => {
  process.env.GIT_AUTHOR_NAME = "t";
  process.env.GIT_AUTHOR_EMAIL = "t@example.com";
  process.env.GIT_COMMITTER_NAME = "t";
  process.env.GIT_COMMITTER_EMAIL = "t@example.com";
});

interface SetupOptions {
  testItems?: number;
  failures?: number;
  improve?: Record<string, unknown> | null;
}

/** Which arms keep their fix: the crew's text, the baseline, or both. */
type Wins = "new" | "old" | "both";

interface World {
  h: Harness;
  asked: () => number;
  /** Item copy ids the fixer was launched for. */
  launches: string[];
  wins: Wins;
  answer: string;
  minutesPerLaunch: number;
  onLaunch?: (n: number) => void;
  searchFails: number;
  run: (extra?: string[]) => Promise<number>;
  output: string[];
  cycles: () => Cycle[];
  events: (runId: string) => { type: string; detail: unknown }[];
}

function seed(l: Ledger, sha: string, id: string, n: number, verdict: "KEEP" | "REJECT"): void {
  insertItem(l, { id, runId: "night-seed", ruleKey: `javascript:T${n}`, file: FILE, issueKeys: [`K${n}`], baseSha: sha, severity: "MAJOR" });
  writeOutcome(l, { itemId: id, attempt: 1, verdict, reasonCode: verdict === "KEEP" ? null : "TEST_FAIL" }, { runId: "night-seed" });
  setItemStatus(l, id, verdict === "KEEP" ? "kept" : "rejected");
}

function setup(options: SetupOptions = {}): World {
  const h = makeHarness();
  // The harness tokens are one letter, which redaction would cut out of every log line.
  Object.assign(h.env, { GITHUB_TOKEN: "github-token-value", SONAR_TOKEN: "sonar-token-value" });
  mkdirSync(join(h.repoRoot, ".nightshift"), { recursive: true });
  const config = JSON.parse(readFileSync(h.configPath, "utf8")) as Record<string, unknown>;
  if (options.improve !== null) {
    config.improve = { enabled: true, testItems: TEST_ITEMS, maxLaunches: 100, ...options.improve };
  }
  writeFileSync(h.configPath, JSON.stringify(config));
  const sha = git(h.remote, "rev-parse", "refs/heads/main").trim();
  const testItems = options.testItems ?? TEST_ITEMS;
  h.withLedger((l) => {
    createRun(l, "night-seed", "night");
    for (let i = 1; i <= testItems; i++) seed(l, sha, `t${i}`, i, "KEEP");
    for (let i = 1; i <= (options.failures ?? 3); i++) seed(l, sha, `f${i}`, 100 + i, "REJECT");
  });
  const issues: SonarIssue[] = Array.from({ length: 120 }, (_, i) => ({ ...originalIssue, key: `K${i + 1}`, rule: `javascript:T${i + 1}` }));

  let asked = 0;
  let offset = 0;
  const nowMs = h.crew.nowMs as () => number;
  const sonar: SonarApi = {
    ...h.sonar,
    async searchIssues() {
      if (world.searchFails > 0) {
        world.searchFails--;
        throw new Error("sonar down");
      }
      return issues;
    },
    async pullRequestAnalysis(_key, number) {
      const pr = h.prs.find((p) => p.number === number);
      const head = pr ? h.remoteBranchSha(pr.head) : null;
      return head === null ? null : { commitSha: head, analysisDate: "", gateStatus: "OK" };
    },
  };
  const fixer: typeof runTirion = async (opts) => {
    world.launches.push(basename(opts.promptFile, "-1.md"));
    offset += world.minutesPerLaunch * 60_000;
    world.onLaunch?.(world.launches.length);
    const crewText = readFileSync(opts.promptFile, "utf8").includes(GOOD);
    if (world.wins === "both" || (world.wins === "new") === crewText) {
      writeFileSync(join(opts.worktree, FILE), "// fixed\n", { flag: "a" });
    }
    const result = { outcome: { status: "completed" }, exit_classification: "success", usage: { total_tokens: 5000 } };
    return { exitCode: 0, signal: null, elapsedMs: 1000, result };
  };
  const ask: AskWriter = async () => {
    asked++;
    return { text: JSON.stringify({ guidance: world.answer, reason: "Smaller changes." }), inputTokens: 10, outputTokens: 5 };
  };
  const world: World = {
    h,
    asked: () => asked,
    launches: [],
    wins: "new",
    answer: GOOD,
    minutesPerLaunch: 0,
    searchFails: 0,
    output: [],
    run: (extra = []) =>
      runImprove({
        argv: ["--config", h.configPath, ...extra],
        env: h.env,
        repoRoot: h.repoRoot,
        clients: { github: h.github, sonar },
        crew: { ...h.crew, runTirion: fixer, nowMs: () => nowMs() + offset },
        listProcesses: async () => "",
        out: (t) => world.output.push(t),
        ask,
      }),
    cycles: () => h.withLedger(listCycles),
    events: (runId) => h.withLedger((l) => listEvents(l, runId)),
  };
  return world;
}

const runDir = (w: World, run: string): string => join(w.h.repoRoot, ".nightshift", "runs", run);
const sha256 = (t: string): string => createHash("sha256").update(t).digest("hex");
const types = (w: World, runId = "improve-1"): string[] => w.events(runId).map((e) => e.type);
const decisions = (w: World): string[] =>
  w.h.withLedger((l) => listAdaptations(l).flatMap((a) => (a.evidenceLabel === null ? [] : [`${a.evidenceLabel}:${a.status}`])));
const inUse = (w: World): string => w.h.withLedger(effectiveHint);

describe("a full cycle", () => {
  it("adopts a winning text, with the plan first and a log that matches the ledger", async () => {
    const w = setup();
    let inUseDuringTest = "";
    w.onLaunch = () => {
      inUseDuringTest = inUse(w);
      // The plan is already in the ledger when the first fixer starts.
      expect(types(w)).toContain("improve_plan");
    };
    expect(await w.run()).toBe(0);
    expect(inUseDuringTest).toBe("baseline");
    expect(inUse(w)).toBe("crew-1");
    expect(w.launches).toHaveLength(2 * TEST_ITEMS);

    const [cycle] = w.cycles() as [Cycle];
    const plan = cycle.plan as NonNullable<Cycle["plan"]>;
    expect(plan).toMatchObject({
      variant: "crew-1",
      against: "baseline",
      repair: 0,
      lessons: "off",
      fixerModel: "m",
      commit: "unknown",
      rule: { MIN_PAIRS: 15, MIN_DISCORDANT: 5, MIN_EFFECT: 4, ALPHA: 0.05 },
    });
    expect(plan.variantSha256).toBe(sha256(GOOD));
    expect(plan.againstSha256).toBe(sha256(HINTS.baseline));
    expect([...plan.trainItemIds].sort()).toEqual(["f1", "f2", "f3"]);
    expect(plan.testItemIds).toHaveLength(TEST_ITEMS);
    expect(plan.testItemIds.every((id) => id.startsWith("t"))).toBe(true);
    expect(w.h.withLedger((l) => listSetItems(l, "improve-1"))).toEqual(plan.testItemIds);
    const prompt = (arm: string): string =>
      readFileSync(join(w.h.repoRoot, ".nightshift", "prompts", `t1-improve-1-${arm}-1.md`), "utf8");
    expect(prompt("with")).toContain(plan.variantText);
    expect(prompt("without")).toContain(plan.againstText);

    const stats = w.h.withLedger((l) => buildCheckpoint(l, "improve-1").stats);
    expect(cycle.decision).toMatchObject({ status: "adopted", n: stats.n, b: stats.b, c: stats.c, p: stats.pHelps, effect: stats.effect });
    expect(cycle.firstLaunchUtc).not.toBeNull();
    expect(w.h.prs.every((p) => p.state === "closed")).toBe(true);

    const logged = readFileSync(join(runDir(w, "improve-1"), "events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as { type: string }).type);
    expect(logged.indexOf("improve_plan")).toBeGreaterThan(-1);
    expect(logged.indexOf("improve_plan")).toBeLessThan(logged.indexOf("improve_pair"));
    expect(logged.lastIndexOf("improve_pair")).toBeLessThan(logged.indexOf("improve_decided"));
    expect(logged.filter((t) => t === "improve_pair")).toHaveLength(TEST_ITEMS);
    expect(readFileSync(join(runDir(w, "improve-1"), "README.md"), "utf8")).toContain("self-improvement");
    const report = readFileSync(join(runDir(w, "improve-1"), "improve-report.md"), "utf8");
    for (const s of [
      "Adopted: the test showed a gain",
      GOOD,
      HINTS.baseline,
      "written by people",
      "written by the crew",
      "Smaller changes.",
      "- f1",
      "| t1 | kept | not kept",
      `- n (counted pairs): ${stats.n}`,
      `- b (only crew-1 kept): ${stats.b}`,
      `- c (only baseline kept): ${stats.c}`,
    ]) {
      expect(report).toContain(s);
    }

    const page = w.h.withLedger((l) => String(adaptPage(listAdaptations(l), listCycles(l)).body));
    for (const s of ["Cycles (1)", "written by people", "written by the crew", `${stats.b} / ${stats.c}`, "Plan recorded"]) {
      expect(page).toContain(s);
    }
    const chat = w.h.withLedger((l) => runChatTool({ ledger: l, repo: "o/r" }, "get_adaptations")) as {
      cycles: { outcome: string }[];
    };
    expect(chat.cycles.map((c) => c.outcome)).toEqual(["adopted"]);

    // The next night uses the adopted text.
    await w.h.run();
    const started = w.h.withLedger((l) => listEvents(l, "test-1").find((e) => e.type === "process_started"));
    expect(started?.detail).toMatchObject({ hint: "crew-1" });
  }, 240_000);

  it.each([
    ["old", "rejected", "does worse"],
    ["both", "candidate", "did not show a gain"],
  ] as const)("does not adopt when the %s arm wins", async (wins, status, sentence) => {
    const w = setup();
    w.wins = wins;
    expect(await w.run()).toBe(0);
    expect(decisions(w)).toEqual([`improve-1:${status}`]);
    expect(inUse(w)).toBe("baseline");
    const [cycle] = w.cycles() as [Cycle];
    expect(verdictSentence(cycle)).toContain(sentence);
    expect(readFileSync(join(runDir(w, "improve-1"), "improve-report.md"), "utf8")).toContain("Not adopted:");
  }, 240_000);
});

describe("skipped cycles launch nothing", () => {
  it.each([
    ["not_enough_failures", { failures: 2 }, GOOD],
    ["not_enough_test_items", { testItems: 14 }, GOOD],
    ["rejected_by_checks", {}, "Too short."],
  ] as const)("%s", async (reason, options, answer) => {
    const w = setup(options);
    w.answer = answer;
    expect(await w.run()).toBe(0);
    const skipped = w.events("improve-1").find((e) => e.type === "improve_skipped");
    expect(skipped?.detail).toMatchObject({ reason });
    expect(w.launches).toHaveLength(0);
    expect(types(w)).not.toContain("improve_plan");
    const [cycle] = w.cycles() as [Cycle];
    expect(outcomeText(cycle)).toBe(`skipped: ${reason}`);
    expect(verdictSentence(cycle)).toContain("Not adopted: nothing was tested");
    expect(String(adaptPage([], [cycle]).body)).toContain(reason);
  }, 60_000);

  it("tests the untested candidate in the next cycle instead of writing another", async () => {
    const w = setup({ testItems: 14 });
    await w.run();
    await w.run();
    expect(w.asked()).toBe(1);
    expect(w.cycles().map((c) => c.variant)).toEqual(["crew-1", "crew-1"]);
  }, 60_000);
});

describe("restarts and limits", () => {
  it("repeats no model call after a crash after the write, and no plan after a crash before the test", async () => {
    const w = setup();
    w.searchFails = 1;
    expect(await w.run()).toBe(1);
    expect(types(w)).toContain("improve_written");
    expect(types(w)).not.toContain("improve_plan");
    // The clone fails: the plan is recorded, then the run dies before any launch.
    const url = w.h.crew.cloneUrl as string;
    w.h.crew.cloneUrl = join(w.h.root, "missing.git");
    expect(await w.run()).not.toBe(0);
    expect(types(w)).toContain("improve_plan");
    expect(w.launches).toHaveLength(0);
    w.h.crew.cloneUrl = url;
    expect(await w.run()).toBe(0);
    expect(w.asked()).toBe(1);
    expect(types(w).filter((t) => t === "improve_plan")).toHaveLength(1);
    expect(types(w).filter((t) => t === "improve_written")).toHaveLength(1);
    expect(decisions(w)).toEqual(["improve-1:adopted"]);
  }, 240_000);

  it("resumes a test that crashed without repeating a finished pair, and never retests", async () => {
    const w = setup();
    w.onLaunch = (n) => {
      if (n === 6) throw new Error("power cut");
    };
    expect(await w.run()).not.toBe(0);
    expect(decisions(w)).toEqual([]);
    delete w.onLaunch;
    expect(await w.run()).toBe(0);
    // Only the launch that was cut off ran twice.
    expect(w.launches).toHaveLength(2 * TEST_ITEMS + 1);
    expect(new Set(w.launches).size).toBe(2 * TEST_ITEMS);
    expect(w.asked()).toBe(1);
    expect(types(w).filter((t) => t === "improve_pair")).toHaveLength(TEST_ITEMS);
    expect(decisions(w)).toEqual(["improve-1:adopted"]);

    // The writer repeats itself: nothing new to test, and the decided version is not tested again.
    expect(await w.run()).toBe(0);
    expect(w.launches).toHaveLength(2 * TEST_ITEMS + 1);
    expect(w.cycles().map(outcomeText)).toEqual(["adopted", "skipped: rejected_by_checks"]);
  }, 240_000);

  it.each([
    ["launch_limit", { maxLaunches: 4 }, 0, 4],
    ["time_limit", { maxMinutes: 10 }, 6, 2],
  ] as const)("stops at the %s with no decision and continues later", async (reason, improve, minutes, launches) => {
    const w = setup({ improve });
    w.minutesPerLaunch = minutes;
    expect(await w.run()).toBe(0);
    expect(w.launches).toHaveLength(launches);
    expect(decisions(w)).toEqual([]);
    expect(w.events("improve-1").filter((e) => e.type === "improve_incomplete").at(-1)?.detail).toEqual({ reason });
    expect(w.cycles().map(outcomeText)).toEqual([`incomplete: ${reason}`]);
    expect(await w.run()).toBe(0);
    expect(w.launches).toHaveLength(2 * launches);
    expect(new Set(w.launches).size).toBe(2 * launches);
    expect(w.cycles()).toHaveLength(1);
  }, 120_000);

  it("drops a planned test whose version was decided elsewhere, and adds no second plan on a dry run", async () => {
    const w = setup();
    const url = w.h.crew.cloneUrl as string;
    w.h.crew.cloneUrl = join(w.h.root, "missing.git");
    await w.run();
    // The open cycle's recorded plan is what a dry run prints.
    expect(await w.run(["--dry-run"])).toBe(0);
    expect(w.output.join("")).toContain('"cycle": 1');
    w.h.withLedger((l) => {
      recordAdaptation(l, {
        kind: "prompt_hint", name: "by hand", params: { variant: "crew-1", text: GOOD }, status: "rejected", evidenceLabel: "manual",
        verdict: null, effect: null, ciLow: null, ciHigh: null, n: null, note: null,
      });
    });
    w.h.crew.cloneUrl = url;
    expect(await w.run()).toBe(0);
    expect(w.launches).toHaveLength(0);
    expect(w.cycles().map(outcomeText)).toEqual(["skipped: variant_already_tested"]);
  }, 60_000);

  it("does not start a planned test against a hint that has changed", async () => {
    const w = setup();
    const url = w.h.crew.cloneUrl as string;
    w.h.crew.cloneUrl = join(w.h.root, "missing.git");
    await w.run();
    w.h.withLedger((l) => {
      recordAdaptation(l, {
        kind: "prompt_hint", name: "by hand", params: { variant: "v2" }, status: "adopted", evidenceLabel: "manual",
        verdict: null, effect: null, ciLow: null, ciHigh: null, n: null, note: null,
      });
    });
    w.h.crew.cloneUrl = url;
    expect(await w.run()).toBe(0);
    expect(w.launches).toHaveLength(0);
    expect(w.cycles().map(outcomeText)).toEqual(["incomplete: hint_in_use_changed"]);
  }, 60_000);

  it("prints only the writer's answer on a dry run that fails the checks", async () => {
    const w = setup();
    w.answer = "Too short.";
    expect(await w.run(["--dry-run"])).toBe(0);
    expect(w.output.join("")).toContain("rejected by checks");
    expect(w.output.join("")).not.toContain("Plan:");
  });

  it("says on a dry run when there are too few test items", async () => {
    const w = setup({ testItems: 3 });
    expect(await w.run(["--dry-run"])).toBe(0);
    expect(w.output.join("")).toContain("not enough test items: found 3");
  });

  it("does not adopt when the hint in use changes during the test", async () => {
    const w = setup();
    w.onLaunch = (n) => {
      if (n !== 1) return;
      w.h.withLedger((l) => {
        recordAdaptation(l, {
          kind: "prompt_hint", name: "by hand", params: { variant: "v2" }, status: "adopted", evidenceLabel: "manual",
          verdict: null, effect: null, ciLow: null, ciHigh: null, n: null, note: null,
        });
      });
    };
    expect(await w.run()).toBe(0);
    expect(inUse(w)).toBe("v2");
    expect(decisions(w)).toEqual(["manual:adopted"]);
    const [cycle] = w.cycles() as [Cycle];
    expect(cycle).toMatchObject({ closed: true, incomplete: "hint_in_use_changed" });
    expect(verdictSentence(cycle)).toContain("changed while the test ran");
  }, 240_000);
});

describe("disabled and dry run", () => {
  it("does nothing when the config does not enable it", async () => {
    const w = setup({ improve: null });
    expect(await w.run()).toBe(0);
    expect(w.output.join("")).toContain("disabled");
    expect(w.asked()).toBe(0);
    expect(w.cycles()).toEqual([]);
  });

  it("prints the plan and stores nothing, also when disabled", async () => {
    const w = setup({ improve: { enabled: false } });
    const count = (): unknown => w.h.withLedger((l) => l.db.prepare("SELECT COUNT(*) AS n FROM events").get());
    const before = count();
    expect(await w.run(["--dry-run"])).toBe(0);
    expect(w.output.join("")).toContain('"testItemIds"');
    expect(w.output.join("")).toContain(GOOD);
    expect(count()).toEqual(before);
    expect(w.h.withLedger(listAdaptations)).toEqual([]);
    expect(w.h.withLedger((l) => listSetItems(l, "improve-1"))).toEqual([]);
    expect(w.launches).toHaveLength(0);
  });

  it("refuses a missing config", async () => {
    const w = setup();
    expect(await w.run(["--config", join(w.h.root, "none.json")])).toBe(78);
  });
});

describe("test item choice", () => {
  const c = (id: string, ruleKey: string, file = `${id}.js`) => ({ id, ruleKey, file, issueKeys: [] });

  it("skips train items and their retries, takes one per rule and file, train rules first", () => {
    const candidates = [c("new", "r2"), c("train", "r1"), c("retry", "r1", "train.js"), c("same", "r2", "new.js"), c("old", "r1")];
    const train = { ids: ["train"], work: new Set([JSON.stringify(["r1", "train.js"])]), rules: new Set(["r1"]) };
    expect(pickTestItems(candidates, train, 9)).toEqual(["old", "new"]);
    expect(pickTestItems(candidates, train, 1)).toEqual(["old"]);
  });

  it("leaves out reserved items and follows the versions a text was based on", async () => {
    const w = setup({ testItems: 17, improve: { testItems: 40 } });
    w.h.withLedger((l) => {
      // Reserves one item of a rule for the benchmark.
      l.db.prepare("UPDATE items SET status = 'queued' WHERE id = 't1'").run();
      l.db.prepare("DELETE FROM outcomes WHERE item_id = 't1'").run();
      expect(reserveBenchmark(l, "javascript:T1", 1).ids).toEqual(["t1"]);
      l.db.prepare("INSERT INTO benchmark_sets (item_id, set_name, reserved_utc) VALUES ('t2', 'hard', '')").run();
      const version = (variant: string, basedOn: string, trainItemIds: string[]) =>
        recordAdaptation(l, {
          kind: "prompt_hint", name: variant, params: { variant, text: variant, basedOn, trainItemIds }, status: "candidate",
          evidenceLabel: variant === "crew-1" ? "old" : null, verdict: null, effect: null, ciLow: null, ciHigh: null, n: null, note: null,
        });
      version("crew-1", "baseline", ["t3"]);
      version("crew-2", "crew-1", ["f1"]);
      expect(trainItemsOf(l, ["crew-2"]).sort()).toEqual(["f1", "t3"]);
    });
    expect(await w.run(["--dry-run"])).toBe(0);
    const out = w.output.join("");
    const plan = JSON.parse(out.slice(out.indexOf("{"))) as { testItemIds: string[] };
    expect(w.asked()).toBe(0);
    for (const id of ["t1", "t2", "t3", "f1"]) expect(plan.testItemIds).not.toContain(id);
    expect(plan.testItemIds).toContain("t4");
  });
});

describe("setup timer", () => {
  it.each([true, false])("enables the improve timer only when enabled: %s", async (enabled) => {
    const commands: string[] = [];
    const deps = {
      platform: "linux",
      expectedRoot: "/r",
      fs: { installUnitFiles: async () => "/units", newestMtimeMs: async () => undefined },
      exec: async (cmd: string, args: string[]) => {
        commands.push([cmd, ...args].join(" "));
        return { code: 0, stdout: "Linger=yes", stderr: "" };
      },
    } as unknown as StepsDeps;
    const ctx = {
      out: { header: () => {}, line: () => {} },
      env: {},
      repoRoot: "/r",
      config: { improve: { enabled } },
      values: {},
      noSystemd: false,
    } as unknown as StepsContext;
    await systemdStep(deps, ctx);
    expect(commands.some((c) => c.includes(IMPROVE_UNIT))).toBe(enabled);
  });
});
