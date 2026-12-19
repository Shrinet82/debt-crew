import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { runTirion } from "../src/agents/tirion-runner.js";
import {
  armOrder,
  benchRunId,
  copyId,
  createCopies,
  reserveBenchmark,
  reserveOrder,
  runBench,
} from "../src/bench/bench.js";
import type { SonarApi } from "../src/crew/env.js";
import {
  createRun,
  getItem,
  insertItem,
  listEvents,
  listMemoryOutcomes,
  nextItem,
  countQueued,
  writeOutcome,
} from "../src/ledger/db.js";
import { git, makeHarness, readCalls, untilLater, FILE, RULE, originalIssue, type Harness } from "./fakes/crew-harness.js";

beforeAll(() => {
  process.env.GIT_AUTHOR_NAME = "t";
  process.env.GIT_AUTHOR_EMAIL = "t@example.com";
  process.env.GIT_COMMITTER_NAME = "t";
  process.env.GIT_COMMITTER_EMAIL = "t@example.com";
});

const T = 120_000;
const ids = ["a", "b", "c", "d", "e"];

function seed(h: Harness, names: string[]): void {
  mkdirSync(join(h.repoRoot, ".nightshift"), { recursive: true });
  const sha = git(h.remote, "rev-parse", "refs/heads/main").trim();
  h.withLedger((l) => {
    createRun(l, "night-seed", "night");
    for (const id of names) {
      insertItem(l, { id, runId: "night-seed", ruleKey: RULE, file: FILE, issueKeys: ["K1"], baseSha: sha, severity: "MAJOR" });
    }
  });
}

function benchSonar(h: Harness): SonarApi {
  return {
    ...h.sonar,
    async searchIssues() {
      return [originalIssue];
    },
    async pullRequestAnalysis(_key, number) {
      const pr = h.prs.find((p) => p.number === number);
      const sha = pr ? h.remoteBranchSha(pr.head) : null;
      return sha === null ? null : { commitSha: sha, analysisDate: "", gateStatus: "OK" };
    },
  };
}

const realisticTirion: typeof runTirion = async (opts) => {
  const run = await runTirion(opts);
  return run.result ? { ...run, result: { ...run.result, usage: { total_tokens: 5000 } } } : run;
};

function bench(h: Harness, label: string, crew: Partial<Harness["crew"]> = {}) {
  return runBench({
    argv: ["--config", h.configPath, "--label", label, "--until", untilLater(h.crew.nowMs as () => number)],
    env: h.env,
    repoRoot: h.repoRoot,
    clients: { github: h.github, sonar: benchSonar(h) },
    crew: { ...h.crew, runTirion: realisticTirion, ...crew },
    listProcesses: async () => "",
    out: () => {},
  });
}

describe("reserve", () => {
  it("is deterministic, refuses a second reserve and hides items from the night loop", () => {
    const h = makeHarness();
    seed(h, ids);
    expect(reserveOrder(ids)).toEqual(reserveOrder([...ids].reverse()));
    const first = h.withLedger((l) => reserveBenchmark(l, RULE, 2));
    expect(first.created).toBe(true);
    expect(first.ids).toEqual(reserveOrder(ids).slice(0, 2));
    const second = h.withLedger((l) => reserveBenchmark(l, RULE, 3));
    expect(second).toEqual({ created: false, ids: first.ids });
    h.withLedger((l) => {
      expect(countQueued(l)).toBe(3);
      const next = nextItem(l);
      expect(next && first.ids.includes(next.id)).toBe(false);
    });
  });

  it("skips items with an outcome and other rules", () => {
    const h = makeHarness();
    seed(h, ["a", "b"]);
    h.withLedger((l) => {
      writeOutcome(l, { itemId: "a", attempt: 1, verdict: "KEEP" });
      insertItem(l, { id: "z", runId: "night-seed", ruleKey: "other", file: FILE });
      expect(reserveBenchmark(l, RULE, 5).ids).toEqual(["b"]);
    });
  });
});

describe("copies", () => {
  it("creates two copies per item with stable arm order", () => {
    const h = makeHarness();
    seed(h, ["a", "b"]);
    h.withLedger((l) => {
      reserveBenchmark(l, RULE, 2);
      createRun(l, benchRunId("x"), "test");
      const created = createCopies(l, benchRunId("x"), "x");
      expect(createCopies(l, benchRunId("x"), "x")).toEqual(created);
      expect(created).toHaveLength(4);
      const order = armOrder("a", "x");
      expect(armOrder("a", "x")).toEqual(order);
      expect([...order].sort()).toEqual(["with", "without"]);
      expect(created.slice(0, 2)).toEqual(order.map((arm) => copyId("a", "x", arm)));
      expect(getItem(l, "a-x-with")).toMatchObject({
        benchOf: "a",
        benchLabel: "x",
        benchArm: "with",
        ruleKey: RULE,
        file: FILE,
        issueKeys: ["K1"],
        runId: benchRunId("x"),
      });
    });
  });
});

describe("runBench", () => {
  function setup() {
    const h = makeHarness();
    seed(h, ["a", "b", "c"]);
    h.withLedger((l) => {
      createRun(l, "night-old", "night");
      writeOutcome(
        l,
        { itemId: "old", attempt: 1, verdict: "KEEP" },
        { runId: "night-old", ruleKey: RULE, file: FILE, diff: "+x\n-y", issueMessages: JSON.stringify(["Fix this"]) },
      );
      reserveBenchmark(l, RULE, 2);
    });
    return h;
  }

  it("runs both arms, closes and deletes every copy, and keeps copies out of memory", async () => {
    const h = setup();
    expect(await bench(h, "baseline")).toBe(0);
    h.withLedger((l) => {
      const reserved = reserveBenchmark(l, RULE, 2).ids;
      for (const id of reserved) {
        for (const arm of ["with", "without"] as const) {
          const copy = getItem(l, copyId(id, "baseline", arm));
          expect(copy?.status).toBe("kept");
        }
      }
      expect(listMemoryOutcomes(l).map((r) => r.itemId)).toEqual(["old"]);
      const snap = listEvents(l, benchRunId("baseline")).find((e) => e.type === "memory_snapshot");
      expect(snap?.detail).toMatchObject({ rows: 1 });
      const withheld = l.db
        .prepare("SELECT result FROM steps WHERE step = 'memory' AND item_id LIKE '%-without'")
        .all() as { result: string }[];
      expect(withheld).toHaveLength(2);
      for (const r of withheld) {
        const parsed = JSON.parse(r.result) as { withMemory: boolean; examples: unknown[]; withheld?: unknown[] };
        expect(parsed.withMemory).toBe(false);
        expect(parsed.examples).toEqual([]);
        expect(parsed.withheld).toBeDefined();
      }
      const withRows = l.db.prepare("SELECT result FROM steps WHERE step = 'memory' AND item_id LIKE '%-with'").all();
      expect(withRows).toHaveLength(2);
    });
    expect(h.calls.filter((c) => c === "label:debt-crew-bench")).toHaveLength(4);
    expect(h.calls).not.toContain("label:debt-crew");
    expect(h.calls.filter((c) => c === "close")).toHaveLength(4);
    expect(h.calls.filter((c) => c === "delete")).toHaveLength(4);
    expect(h.prs.every((p) => p.state === "closed" && p.labels.includes("debt-crew-bench"))).toBe(true);
    const prompt = readFileSync(join(h.repoRoot, ".nightshift", "prompts", `${copyId(reserveOrder(["a", "b", "c"]).slice(0, 1)[0]!, "baseline", "without")}-1.md`), "utf8");
    expect(prompt).not.toContain("Similar past fixes");
    expect(await bench(h, "baseline")).not.toBe(0);
    expect(await bench(h, "Bad Label")).not.toBe(0);
  }, T);

  it("continues after a crash without repeating finished steps", async () => {
    const h = setup();
    let launches = 0;
    const crash = async (opts: Parameters<typeof runTirion>[0]) => {
      launches++;
      if (launches === 2) throw new Error("killed");
      return realisticTirion(opts);
    };
    expect(await bench(h, "after-night-1", { runTirion: crash })).toBe(1);
    expect(await bench(h, "after-night-1")).toBe(0);
    h.withLedger((l) => {
      const done = l.db.prepare("SELECT COUNT(*) AS n FROM items WHERE bench_label = 'after-night-1' AND status IN ('kept', 'rejected')").get();
      expect(done).toEqual({ n: 4 });
    });
    const firstCopy = copyId(reserveOrder(["a", "b", "c"])[0]!, "after-night-1", armOrder(reserveOrder(["a", "b", "c"])[0]!, "after-night-1")[0]!);
    expect(readCalls(join(h.repoRoot, ".nightshift", "results", `${firstCopy}-1.json.calls`))).toBe(1);
  }, T);
});
