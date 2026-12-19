import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { runTirion } from "../src/agents/tirion-runner.js";
import {
  benchRunId,
  copyId,
  readBenchConfig,
  reserveBenchmark,
  reserveFromRejected,
  reserveOrder,
  runBench,
} from "../src/bench/bench.js";
import { buildCheckpoint, formatReport } from "../src/bench/report.js";
import type { SonarApi } from "../src/crew/env.js";
import {
  createRun,
  insertItem,
  insertLesson,
  insertSetItems,
  listEvents,
  listLessons,
  listSetItems,
  openLedger,
  recordEvent,
  writeOutcome,
  type Ledger,
} from "../src/ledger/db.js";
import { formatGate, gateNote, runLessonGate } from "../src/memory/gate.js";
import { git, makeHarness, originalIssue, untilLater, FILE, RULE, type Harness } from "./fakes/crew-harness.js";

beforeAll(() => {
  process.env.GIT_AUTHOR_NAME = "t";
  process.env.GIT_AUTHOR_EMAIL = "t@example.com";
  process.env.GIT_COMMITTER_NAME = "t";
  process.env.GIT_COMMITTER_EMAIL = "t@example.com";
});

const T = 120_000;

function freshLedger(): Ledger {
  const dir = mkdtempSync(join(tmpdir(), "hard-bench-"));
  let tick = 0;
  const ledger = openLedger(join(dir, "l.db"), {
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString(),
  });
  createRun(ledger, "night-seed", "night");
  return ledger;
}

const add = (l: Ledger, id: string, extra: Partial<Parameters<typeof insertItem>[1]> = {}): void =>
  insertItem(l, { id, runId: "night-seed", ruleKey: "r", file: "f.js", ...extra });

describe("reserveFromRejected", () => {
  it("counts item and bench copy rejections, ignores TIRION_NO_CHANGE and leaves main alone", () => {
    const l = freshLedger();
    for (const id of ["a", "b", "c", "d", "e"]) add(l, id);
    add(l, "b-x-with", { benchOf: "b", benchLabel: "x", benchArm: "with" });
    add(l, "c-x-with", { benchOf: "c", benchLabel: "x", benchArm: "with" });
    writeOutcome(l, { itemId: "a", attempt: 1, verdict: "REJECT", reasonCode: "TEST_FAIL" });
    writeOutcome(l, { itemId: "b-x-with", attempt: 1, verdict: "REJECT", reasonCode: "BUILD_FAIL" });
    writeOutcome(l, { itemId: "c-x-with", attempt: 1, verdict: "REJECT", reasonCode: "TIRION_NO_CHANGE" });
    writeOutcome(l, { itemId: "d", attempt: 1, verdict: "KEEP" });
    const res = reserveFromRejected(l, "hard");
    expect(res.created).toBe(true);
    expect([...res.ids].sort()).toEqual(["a", "b"]);
    expect(res.ids).toEqual(reserveOrder(["a", "b"]));
    expect(listSetItems(l, "hard")).toEqual(res.ids);
    expect(listSetItems(l, "main")).toEqual([]);
    expect(reserveFromRejected(l, "hard")).toEqual({ created: false, ids: res.ids });
    expect(reserveBenchmark(l, "r", 1).created).toBe(true);
  });

  it("takes up to count", () => {
    const l = freshLedger();
    for (const id of ["a", "b", "c"]) {
      add(l, id);
      writeOutcome(l, { itemId: id, attempt: 1, verdict: "REJECT", reasonCode: "TEST_FAIL" });
    }
    expect(reserveFromRejected(l, "hard", 2).ids).toEqual(reserveOrder(["a", "b", "c"]).slice(0, 2));
  });
});

function seedGate(opts: { helps: boolean }): Ledger {
  const l = freshLedger();
  const items = Array.from({ length: 20 }, (_, i) => `i${i}`);
  for (const id of items) add(l, id);
  insertSetItems(l, "hard", items);
  insertLesson(l, { id: "L1", ruleKey: "r", reasonCode: "X", text: "t1", sourceItemIds: ["z"] });
  insertLesson(l, { id: "L2", ruleKey: "r", reasonCode: "X", text: "t2", sourceItemIds: ["z"] });
  insertLesson(l, { id: "L3", ruleKey: "r", reasonCode: "X", text: "t3", sourceItemIds: ["z"] });
  createRun(l, benchRunId("g"), "test");
  recordEvent(l, { runId: benchRunId("g"), type: "bench_config", detail: { set: "hard", lessons: "candidate" } });
  items.forEach((id, i) => {
    for (const arm of ["with", "without"] as const) {
      const copy = copyId(id, "g", arm);
      add(l, copy, { benchOf: id, benchLabel: "g", benchArm: arm });
      const kept = arm === "with" ? true : !(opts.helps && i < 8);
      writeOutcome(l, { itemId: copy, attempt: 1, verdict: kept ? "KEEP" : "REJECT", reasonCode: kept ? null : "TEST_FAIL" });
      recordEvent(l, {
        runId: benchRunId("g"),
        itemId: copy,
        attempt: 1,
        type: "memory_retrieved",
        detail: arm === "with" ? { lessonIds: i < 4 ? ["L1", "L2"] : [] } : { withheldLessonIds: ["L3"] },
      });
    }
  });
  return l;
}

describe("report with sets", () => {
  it("shows set, lessons and the lessons shown per item", () => {
    const l = seedGate({ helps: true });
    const report = buildCheckpoint(l, "g");
    expect(report.set).toBe("hard");
    expect(report.stats).toMatchObject({ n: 20, b: 8, c: 0 });
    const text = formatReport(report);
    expect(text).toContain("Set: hard");
    expect(text).toContain("Lessons: candidate");
    expect(text).toContain("| i0 | kept | not kept | - / TEST_FAIL | 2 |");
    expect(text).toContain("| i10 | kept | kept | - / - | 0 |");
  });

  it("reads old runs as set main with unknown lessons", () => {
    const l = freshLedger();
    createRun(l, benchRunId("old"), "test");
    expect(readBenchConfig(l, "old")).toEqual({ set: "main", lessons: null });
    const text = formatReport(buildCheckpoint(l, "old"));
    expect(text).toContain("Set: main");
    expect(text).toContain("Lessons: n/a");
  });
});

describe("lessons gate", () => {
  it("promotes shown candidates when memory helps, and does nothing the second time", () => {
    const l = seedGate({ helps: true });
    const res = runLessonGate(l, "g");
    expect(res).toMatchObject({ verdict: "memory_helps", promoted: true, repeated: false, lessonIds: ["L1", "L2"] });
    const lessons = listLessons(l);
    expect(lessons.map((x) => x.status)).toEqual(["promoted", "promoted", "candidate"]);
    expect(lessons[0]!.statusNote).toBe(gateNote("g", "memory_helps", res.effect, res.p));
    expect(lessons[0]!.statusNote).toContain("g");
    expect(lessons[2]!.statusNote).toBeNull();
    const gateEvents = () => listEvents(l, benchRunId("g")).filter((e) => e.type === "lesson_gate");
    expect(gateEvents()).toHaveLength(1);
    expect(gateEvents()[0]!.detail).toMatchObject({ label: "g", verdict: "memory_helps", lessonIds: ["L1", "L2"] });
    const again = runLessonGate(l, "g");
    expect(again).toMatchObject({ repeated: true, promoted: true, lessonIds: ["L1", "L2"] });
    expect(gateEvents()).toHaveLength(1);
    expect(formatGate(res)).toContain("2 lesson(s) promoted");
    expect(formatGate(again)).toContain("already ran");
  });

  it("keeps candidates and records the verdict otherwise", () => {
    const l = seedGate({ helps: false });
    const res = runLessonGate(l, "g");
    expect(res.promoted).toBe(false);
    expect(res.verdict).not.toBe("memory_helps");
    const lessons = listLessons(l);
    expect(lessons.map((x) => x.status)).toEqual(["candidate", "candidate", "candidate"]);
    expect(lessons[0]!.statusNote).toContain(res.verdict);
    expect(lessons[1]!.statusNote).toContain("p ");
    expect(formatGate(res)).toContain("left as candidates");
    expect(listEvents(l, benchRunId("g")).filter((e) => e.type === "lesson_gate")).toHaveLength(1);
    expect(runLessonGate(l, "g").repeated).toBe(true);
  });

  it("never touches retired or already promoted lessons", () => {
    const l = seedGate({ helps: true });
    l.db.prepare("UPDATE lessons SET status = 'retired' WHERE id = 'L1'").run();
    expect(runLessonGate(l, "g").lessonIds).toEqual(["L2"]);
    expect(listLessons(l).map((x) => x.status)).toEqual(["retired", "promoted", "candidate"]);
  });
});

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

function bench(h: Harness, args: string[]) {
  return runBench({
    argv: ["--config", h.configPath, "--until", untilLater(h.crew.nowMs as () => number), ...args],
    env: h.env,
    repoRoot: h.repoRoot,
    clients: { github: h.github, sonar: benchSonar(h) },
    crew: { ...h.crew, runTirion: realisticTirion },
    listProcesses: async () => "",
    out: () => {},
  });
}

describe("runBench with a named set", () => {
  it("runs only the set's items, stores set and lessons mode, and overrides lessons for the run", async () => {
    const h = makeHarness();
    mkdirSync(join(h.repoRoot, ".nightshift"), { recursive: true });
    const sha = git(h.remote, "rev-parse", "refs/heads/main").trim();
    h.withLedger((l) => {
      createRun(l, "night-seed", "night");
      for (const id of ["a", "b", "c"]) {
        insertItem(l, { id, runId: "night-seed", ruleKey: RULE, file: FILE, issueKeys: ["K1"], baseSha: sha, severity: "MAJOR" });
      }
      writeOutcome(l, { itemId: "b", attempt: 1, verdict: "REJECT", reasonCode: "TEST_FAIL" });
      insertLesson(l, { id: "L1", ruleKey: RULE, reasonCode: "TEST_FAIL", text: "Do not x; instead y.", sourceItemIds: ["zz"], matchText: `${RULE} ${FILE}` });
      reserveBenchmark(l, RULE, 1);
      expect(reserveFromRejected(l, "hard").ids).toEqual(["b"]);
    });
    expect(await bench(h, ["--label", "bad", "--set", "Bad Set"])).not.toBe(0);
    expect(await bench(h, ["--label", "bad", "--lessons", "sometimes"])).not.toBe(0);
    expect(await bench(h, ["--label", "nope", "--set", "missing"])).not.toBe(0);
    expect(await bench(h, ["--label", "h1", "--set", "hard", "--lessons", "candidate"])).toBe(0);
    h.withLedger((l) => {
      expect(readBenchConfig(l, "h1")).toEqual({ set: "hard", lessons: "candidate" });
      const copies = l.db.prepare("SELECT bench_of FROM items WHERE bench_label = 'h1'").all() as { bench_of: string }[];
      expect(new Set(copies.map((c) => c.bench_of))).toEqual(new Set(["b"]));
      expect(copies).toHaveLength(2);
      const report = buildCheckpoint(l, "h1");
      expect(report.pairs.map((p) => p.itemId)).toEqual(["b"]);
      expect(report.lessonsShown).toEqual({ b: ["L1"] });
      const without = l.db
        .prepare("SELECT detail FROM events WHERE item_id = ? AND type = 'memory_retrieved'")
        .get(copyId("b", "h1", "without")) as { detail: string };
      expect(JSON.parse(without.detail)).toMatchObject({ withheldLessonIds: ["L1"] });
    });
    expect(await bench(h, ["--label", "h2", "--set", "hard", "--lessons", "off"])).toBe(0);
    h.withLedger((l) => {
      expect(readBenchConfig(l, "h2").lessons).toBe("off");
      expect(buildCheckpoint(l, "h2").lessonsShown).toEqual({ b: [] });
    });
    expect(await bench(h, ["--label", "m1"])).toBe(0);
    h.withLedger((l) => {
      expect(readBenchConfig(l, "m1").set).toBe("main");
      expect(buildCheckpoint(l, "m1").pairs.map((p) => p.itemId)).toEqual(listSetItems(l, "main"));
    });
  }, T);
});
