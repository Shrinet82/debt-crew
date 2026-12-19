import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildFixerPrompt, type FixerPromptInput } from "../src/agents/fixer-prompt.js";
import type { StepContext } from "../src/crew/attempt.js";
import {
  closeLedger,
  createRun,
  getLessonsByIds,
  insertItem,
  insertLesson,
  listEvents,
  listLessons,
  openLedger,
  setLessonStatus,
  writeOutcome,
  type Lesson,
  type Ledger,
  type MemoryOutcome,
} from "../src/ledger/db.js";
import {
  buildLessonPrompt,
  checkLesson,
  distillLessons,
  groupRejections,
  lessonId,
  lessonsRunId,
  selectLessons,
  type AskLesson,
} from "../src/memory/lessons.js";
import { runMemoryStep } from "../src/memory/stored.js";

const out = (over: Partial<MemoryOutcome>): MemoryOutcome => ({
  itemId: "a", attempt: 1, verdict: "REJECT", reasonCode: "BUILD_FAIL", humanDecision: null, runId: "night-1",
  ruleKey: "S1", file: "f.ts", linesChanged: 1, diff: "--- a\n+++ b\n-x\n+(?!\\s)y\n ctx", context: null,
  issueMessages: JSON.stringify(["msg"]), prNumber: null, createdUtc: null, decidedUtc: null, detailError: "boom", ...over,
});

const lesson = (over: Partial<Lesson>): Lesson => ({
  id: "l1", ruleKey: "S1", reasonCode: "BUILD_FAIL", text: "Do not x; instead y.", sourceItemIds: ["z"],
  status: "promoted", createdUtc: "2026-01-01", statusUtc: null, statusNote: null, ...over,
});

describe("pure helpers", () => {
  it("groups rejections by rule and reason and skips no-change", () => {
    const groups = groupRejections([
      out({ itemId: "a" }), out({ itemId: "b" }), out({ itemId: "c", reasonCode: "TEST_FAIL" }),
      out({ itemId: "d", reasonCode: "TIRION_NO_CHANGE" }), out({ itemId: "e", verdict: "KEEP" }),
      out({ itemId: "f", ruleKey: null }), out({ itemId: "g", reasonCode: null }),
    ]);
    expect(groups.map((g) => [g.ruleKey, g.reasonCode, g.rows.length])).toEqual([["S1", "BUILD_FAIL", 2], ["S1", "TEST_FAIL", 1]]);
  });
  it("hashes ids stably regardless of order", () => {
    expect(lessonId("S1", "R", ["b", "a"])).toBe(lessonId("S1", "R", ["a", "b", "a"]));
    expect(lessonId("S1", "R", ["a"])).not.toBe(lessonId("S2", "R", ["a"]));
    expect(lessonId("S1", "R", ["a"])).toHaveLength(16);
    expect(lessonId("S1", "R", ["b", "B", "a", "10", "9"])).toBe(lessonId("S1", "R", ["9", "10", "a", "B", "b"]));
  });
  it("builds a capped prompt with changed lines only", () => {
    const rows = Array.from({ length: 7 }, (_, i) => out({ itemId: `i${i}`, diff: `+${"x".repeat(5000)}`, detailError: "e".repeat(5000) }));
    const p = buildLessonPrompt({ ruleKey: "S1", reasonCode: "BUILD_FAIL", rows });
    expect(p).toContain("Do not ...; instead ...");
    expect(p).toContain("## Attempt 5");
    expect(p).not.toContain("## Attempt 6");
    expect(p).toContain("[cut]");
    expect(p.length).toBeLessThan(12_000);
    const small = buildLessonPrompt({ ruleKey: "S1", reasonCode: "BUILD_FAIL", rows: [out({})] });
    expect(small).toContain("+(?!\\s)y");
    expect(small).not.toContain("ctx");
    expect(small).toContain("- msg");
  });
  it("checks answers", () => {
    expect(checkLesson("  Do not a; instead b.  ")).toEqual({ ok: true, text: "Do not a; instead b." });
    expect(checkLesson("   ").ok).toBe(false);
    expect(checkLesson("x".repeat(401)).ok).toBe(false);
    expect(checkLesson("x".repeat(400)).ok).toBe(true);
  });
});

describe("selectLessons", () => {
  const q = { ruleKey: "S1", itemId: "me", benchOf: null, mode: "promoted" as const };
  it("matches the rule", () => {
    expect(selectLessons([lesson({}), lesson({ id: "l2", ruleKey: "S2" })], q).map((l) => l.id)).toEqual(["l1"]);
  });
  it("leaves out lessons learned from the item or its bench original", () => {
    const all = [lesson({ id: "own", sourceItemIds: ["me"] }), lesson({ id: "orig", sourceItemIds: ["o"] }), lesson({ id: "ok" })];
    expect(selectLessons(all, { ...q, benchOf: "o" }).map((l) => l.id)).toEqual(["ok"]);
  });
  it("filters by status and mode", () => {
    const all = [lesson({ id: "p" }), lesson({ id: "c", status: "candidate" }), lesson({ id: "r", status: "retired" })];
    expect(selectLessons(all, q).map((l) => l.id)).toEqual(["p"]);
    expect(selectLessons(all, { ...q, mode: "candidate" }).map((l) => l.id).sort()).toEqual(["c", "p"]);
    expect(selectLessons(all, { ...q, mode: "off" })).toEqual([]);
  });
  it("caps at five, newest first", () => {
    const all = Array.from({ length: 7 }, (_, i) => lesson({ id: `l${i}`, createdUtc: `2026-01-0${i + 1}` }));
    expect(selectLessons(all, q).map((l) => l.id)).toEqual(["l6", "l5", "l4", "l3", "l2"]);
  });
});

describe("prompt section", () => {
  const base: FixerPromptInput = {
    item: { rule: "S1", file: "a.ts" }, issues: [], fileExcerpt: "x", ruleName: "n", limits: { maxFiles: 1, maxLines: 2 },
  };
  it("shows lessons after the task section", () => {
    const p = buildFixerPrompt({ ...base, lessons: ["Do not a; instead b."], withMemory: true });
    expect(p).toContain("## Lessons from past failures\n\n- Do not a; instead b.");
    expect(p.indexOf("## Task")).toBeLessThan(p.indexOf("## Lessons from past failures"));
  });
  it("hides lessons when empty, absent or withMemory is false", () => {
    expect(buildFixerPrompt({ ...base, lessons: [] })).not.toContain("Lessons from past failures");
    expect(buildFixerPrompt(base)).not.toContain("Lessons from past failures");
    expect(buildFixerPrompt({ ...base, lessons: ["x"], withMemory: false })).not.toContain("Lessons from past failures");
  });
});

describe("ledger and distill", () => {
  let dir: string;
  let ledger: Ledger;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "les-"));
    ledger = openLedger(join(dir, "l.db"));
    createRun(ledger, "night-1", "night");
  });
  afterEach(() => {
    closeLedger(ledger);
    rmSync(dir, { recursive: true, force: true });
  });
  const seed = (id: string, benchOf?: string) => {
    insertItem(ledger, { id, runId: "night-1", ruleKey: "S1", file: "f.ts", benchOf });
    writeOutcome(ledger, { itemId: id, attempt: 1, verdict: "REJECT", reasonCode: "BUILD_FAIL" }, {
      runId: "night-1", ruleKey: "S1", file: "f.ts", diff: "+a", detailError: "err", issueMessages: JSON.stringify(["m"]),
    });
  };
  const deps = (ask: AskLesson) => ({ ask, modelId: "m", prices: { inputPerMillion: 1, outputPerMillion: 2 }, runId: "night-1" });

  it("inserts, lists, updates and fetches lessons", () => {
    expect(insertLesson(ledger, { id: "l1", ruleKey: "S1", reasonCode: "R", text: "t", sourceItemIds: ["a"] })).toBe(true);
    expect(insertLesson(ledger, { id: "l1", ruleKey: "S1", reasonCode: "R", text: "t", sourceItemIds: ["a"] })).toBe(false);
    insertLesson(ledger, { id: "l2", ruleKey: "S2", reasonCode: "R", text: "u", sourceItemIds: ["b"] });
    expect(listLessons(ledger, { statuses: ["candidate"], ruleKey: "S1" }).map((l) => l.id)).toEqual(["l1"]);
    expect(setLessonStatus(ledger, "l1", "promoted", "good")).toBe(true);
    expect(setLessonStatus(ledger, "nope", "promoted", null)).toBe(false);
    expect(listLessons(ledger, { statuses: ["promoted"] })[0]).toMatchObject({ id: "l1", statusNote: "good", sourceItemIds: ["a"] });
    expect(getLessonsByIds(ledger, ["l2", "missing", "l1"]).map((l) => l.id)).toEqual(["l2", "l1"]);
  });

  it("distills one candidate per group, records events, and is repeatable", async () => {
    seed("a");
    seed("b", "a");
    seed("c");
    const calls: string[] = [];
    const ask: AskLesson = (p) => {
      calls.push(p);
      return Promise.resolve({ text: "Do not a; instead b.", inputTokens: 1_000_000, outputTokens: 500_000 });
    };
    const lines = await distillLessons(ledger, deps(ask));
    expect(lines).toHaveLength(1);
    expect(calls).toHaveLength(1);
    const stored = listLessons(ledger);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ status: "candidate", sourceItemIds: ["a", "c"] });
    const ev = listEvents(ledger, "night-1").find((e) => e.type === "lesson_distilled");
    expect(ev?.detail).toMatchObject({ rule: "S1", reason: "BUILD_FAIL", sources: ["a", "c"], inputTokens: 1_000_000, costUsd: 2 });
    expect(await distillLessons(ledger, deps(ask))).toHaveLength(0);
    expect(calls).toHaveLength(1);
  });

  it("records an event and skips on model error or bad answer", async () => {
    seed("a");
    await distillLessons(ledger, deps(() => Promise.reject(new Error("down"))));
    await distillLessons(ledger, deps(() => Promise.resolve({ text: "", inputTokens: 1, outputTokens: 1 })));
    expect(listLessons(ledger)).toHaveLength(0);
    const kinds = listEvents(ledger, "night-1").filter((e) => e.type === "lesson_failed").map((e) => (e.detail as { kind: string }).kind);
    expect(kinds).toEqual(["model_error", "bad_answer"]);
  });

  describe("memory step", () => {
    const ctx = (itemId: string): StepContext => ({ ledger, itemId, attempt: 1, runId: "night-1", prior: () => null });
    const input = (withMemory: boolean) => ({ withMemory, ruleKey: "S1", file: "f.ts", issueMessages: [], context: "", lessonsMode: "promoted" as const });
    beforeEach(() => {
      insertItem(ledger, { id: "orig", runId: "night-1", ruleKey: "S1", file: "f.ts" });
      insertItem(ledger, { id: "copy", runId: "night-1", ruleKey: "S1", file: "f.ts", benchOf: "orig" });
      insertItem(ledger, { id: "other", runId: "night-1", ruleKey: "S1", file: "f.ts" });
      insertLesson(ledger, { id: "fromOrig", ruleKey: "S1", reasonCode: "R", text: "t", sourceItemIds: ["orig"] });
      insertLesson(ledger, { id: "fromX", ruleKey: "S1", reasonCode: "R", text: "t", sourceItemIds: ["x"] });
      setLessonStatus(ledger, "fromOrig", "promoted", null);
      setLessonStatus(ledger, "fromX", "promoted", null);
    });
    it("stores chosen lessons, leaving out the bench original's", async () => {
      const r = await runMemoryStep(ctx("copy"), input(true));
      expect(r.lessonIds).toEqual(["fromX"]);
      const ev = listEvents(ledger, "night-1").find((e) => e.type === "memory_retrieved");
      expect((ev?.detail as { lessonIds: string[] }).lessonIds).toEqual(["fromX"]);
    });
    it("records withheld lessons for the without arm", async () => {
      const r = await runMemoryStep(ctx("other"), input(false));
      expect(r.lessonIds).toBeUndefined();
      expect(r.withheldLessonIds?.sort()).toEqual(["fromOrig", "fromX"]);
    });
  });
});

describe("lessonsRunId", () => {
  it("is a lessons- id with a digits-only UTC timestamp, never a night- id", () => {
    const id = lessonsRunId(new Date("2026-12-19T06:00:00.123Z"));
    expect(id).toBe("lessons-20261219T060000Z");
    expect(id.startsWith("night-")).toBe(false);
  });
});
