import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildFixerPrompt, type FixerPromptInput } from "../src/agents/fixer-prompt.js";
import type { StepContext } from "../src/crew/attempt.js";
import {
  closeLedger,
  createRun,
  finishStep,
  getLessonsByIds,
  type DistillOutcome,
  insertItem,
  insertLesson,
  listEvents,
  listLessons,
  openLedger,
  setLessonStatus,
  writeOutcome,
  type Lesson,
  type Json,
  type Ledger,
} from "../src/ledger/db.js";
import {
  buildLessonPrompt,
  checkLesson,
  distillLessons,
  lessonId,
  lessonsRunId,
  retireLessons,
  selectLessons,
  type AskLesson,
  type DistillDeps,
} from "../src/memory/lessons.js";
import { runMemoryStep } from "../src/memory/stored.js";

const out = (over: Partial<DistillOutcome>): DistillOutcome => ({
  itemId: "a", attempt: 1, verdict: "REJECT", reasonCode: "BUILD_FAIL", humanDecision: null, runId: "night-1",
  ruleKey: "S1", file: "f.ts", linesChanged: 1, diff: "--- a\n+++ b\n-x\n+(?!\\s)y\n ctx", context: "const re = /x/;",
  issueMessages: JSON.stringify(["msg"]), prNumber: null, createdUtc: null, decidedUtc: null, detailError: null, benchOf: null, ...over,
});

const lesson = (over: Partial<Lesson>): Lesson => ({
  id: "l1", ruleKey: "S1", reasonCode: "BUILD_FAIL", text: "Do not x; instead y.", sourceItemIds: ["z"],
  status: "promoted", createdUtc: "2026-01-01", statusUtc: null, statusNote: null, matchText: "alpha beta gamma delta", ...over,
});

describe("pure helpers", () => {
  it("hashes ids from rule, reason, outcome item and attempt", () => {
    expect(lessonId("S1", "R", "a", 1)).toBe(lessonId("S1", "R", "a", 1));
    expect(lessonId("S1", "R", "a", 1)).not.toBe(lessonId("S1", "R", "a", 2));
    expect(lessonId("S1", "R", "a", 1)).not.toBe(lessonId("S1", "R", "b", 1));
    expect(lessonId("S1", "R", "a", 1)).not.toBe(lessonId("S2", "R", "a", 1));
    expect(lessonId("S1", "R", "a", 1)).toHaveLength(16);
  });
  it("builds a capped prompt with the flagged code, changed lines and evidence", () => {
    const p = buildLessonPrompt(out({ diff: `+${"x".repeat(5000)}`, context: "c".repeat(5000) }), "Error: boom");
    expect(p).toContain("Do not <the specific construct");
    expect(p).toContain("[cut]");
    expect(p.length).toBeLessThan(5000);
    const small = buildLessonPrompt(out({}), "Unterminated regexp literal");
    expect(small).toContain("+(?!\\s)y");
    expect(small).not.toContain("ctx");
    expect(small).toContain("- msg");
    expect(small).toContain("const re = /x/;");
    expect(small).toContain("Unterminated regexp literal");
  });
  it("checks answers", () => {
    expect(checkLesson("  Do not a; instead b.  ")).toEqual({ ok: true, text: "Do not a; instead b." });
    expect(checkLesson("   ").ok).toBe(false);
    expect(checkLesson("x".repeat(401)).ok).toBe(false);
    expect(checkLesson("x".repeat(400)).ok).toBe(true);
  });
});

describe("selectLessons", () => {
  const q = { ruleKey: "S1", itemId: "me", benchOf: null, mode: "promoted" as const, context: "alpha beta gamma delta" };
  const filler = lesson({ id: "filler", matchText: "banana cherry", sourceItemIds: ["f"] });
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
  it("never shows lessons without match text", () => {
    expect(selectLessons([lesson({ id: "old", matchText: null }), lesson({ id: "empty", matchText: "" })], q)).toEqual([]);
  });
  it("ranks the matching lesson first and drops the weak one", () => {
    const strong = lesson({ id: "strong", matchText: "alpha beta gamma delta", sourceItemIds: ["s"] });
    const weak = lesson({ id: "weak", matchText: "alpha banana cherry", sourceItemIds: ["w"] });
    const got = selectLessons([weak, filler, strong], q);
    expect(got.map((l) => l.id)).toEqual(["strong"]);
    expect(got[0]?.score).toBeGreaterThan(0);
  });
  it("ranks against the best hit, not the highest score the query could earn", () => {
    const words = Array.from({ length: 40 }, (_, i) => `tok${i}x`);
    const long = { ...q, context: words.join(" ") };
    const best = lesson({ id: "best", matchText: words.slice(0, 6).join(" "), sourceItemIds: ["b"] });
    const near = lesson({ id: "near", matchText: words.slice(0, 5).join(" "), sourceItemIds: ["n"] });
    const low = lesson({ id: "low", matchText: `${words[0]} other words here`, sourceItemIds: ["w"] });
    const got = selectLessons([low, near, best, filler], long);
    expect(got.map((l) => l.id)).toEqual(["best", "near"]);
  });
  it("shows at most three, best first", () => {
    const all = ["a", "b", "c", "d", "e"].map((x) => lesson({ id: x, matchText: "alpha beta gamma delta", sourceItemIds: [x] }));
    const got = selectLessons([...all, filler], q);
    expect(got).toHaveLength(3);
    expect(got[0]?.score).toBeGreaterThanOrEqual(got[2]?.score ?? 0);
  });
  it("shows nothing when nothing matches", () => {
    expect(selectLessons([lesson({ matchText: "banana" }), filler], q)).toEqual([]);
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
  const seed = (id: string, over: { benchOf?: string; reason?: string; attempt?: number; prNumber?: number } = {}) => {
    insertItem(ledger, { id, runId: "night-1", ruleKey: "S1", file: "f.ts", benchOf: over.benchOf });
    writeOutcome(ledger, { itemId: id, attempt: over.attempt ?? 1, verdict: "REJECT", reasonCode: over.reason ?? "BUILD_FAIL" }, {
      runId: "night-1", ruleKey: "S1", file: "f.ts", diff: "-x\n+a", context: "ctx code", issueMessages: JSON.stringify(["m"]),
      prNumber: over.prNumber ?? null,
    });
  };
  const step = (id: string, name: string, result: Json) => finishStep(ledger, { itemId: id, attempt: 1, step: name }, "done", result);
  const deps = (ask: AskLesson, extra: Partial<DistillDeps> = {}) => ({
    ask, modelId: "m", prices: { inputPerMillion: 1, outputPerMillion: 2 }, runId: "night-1", ...extra,
  });
  const answer = (calls: string[]): AskLesson => (p) => {
    calls.push(p);
    return Promise.resolve({ text: "Do not a, because b; instead c.", inputTokens: 1_000_000, outputTokens: 500_000 });
  };

  it("inserts, lists, updates and fetches lessons", () => {
    expect(insertLesson(ledger, { id: "l1", ruleKey: "S1", reasonCode: "R", text: "t", sourceItemIds: ["a"], matchText: "m" })).toBe(true);
    expect(insertLesson(ledger, { id: "l1", ruleKey: "S1", reasonCode: "R", text: "t", sourceItemIds: ["a"] })).toBe(false);
    insertLesson(ledger, { id: "l2", ruleKey: "S2", reasonCode: "R", text: "u", sourceItemIds: ["b"] });
    expect(listLessons(ledger, { statuses: ["candidate"], ruleKey: "S1" }).map((l) => l.id)).toEqual(["l1"]);
    expect(setLessonStatus(ledger, "l1", "promoted", "good")).toBe(true);
    expect(setLessonStatus(ledger, "nope", "promoted", null)).toBe(false);
    expect(listLessons(ledger, { statuses: ["promoted"] })[0]).toMatchObject({ id: "l1", statusNote: "good", sourceItemIds: ["a"], matchText: "m" });
    expect(listLessons(ledger).find((l) => l.id === "l2")?.matchText).toBeNull();
    expect(getLessonsByIds(ledger, ["l2", "missing", "l1"]).map((l) => l.id)).toEqual(["l2", "l1"]);
  });

  it("adds match_text to a ledger created before the column existed", () => {
    const old = join(dir, "old.db");
    const raw = new Database(old);
    raw.exec("CREATE TABLE lessons (id TEXT PRIMARY KEY, rule_key TEXT NOT NULL, reason_code TEXT NOT NULL, text TEXT NOT NULL, source_item_ids TEXT NOT NULL, status TEXT NOT NULL, created_utc TEXT, status_utc TEXT, status_note TEXT)");
    raw.close();
    const migrated = openLedger(old);
    insertLesson(migrated, { id: "x", ruleKey: "S1", reasonCode: "R", text: "t", sourceItemIds: [], matchText: "m" });
    expect(listLessons(migrated)[0]?.matchText).toBe("m");
    closeLedger(migrated);
  });

  it("distills one lesson per failed attempt, bench copies with the original as source, and never twice", async () => {
    seed("a");
    seed("b", { benchOf: "a" });
    seed("c", { reason: "TIRION_NO_CHANGE" });
    seed("d", { reason: "INFRA_FAIL" });
    seed("e", { reason: "TEST_FAIL", attempt: 2 });
    step("a", "local_checks", { reasonCode: "BUILD_FAIL", output: { build: "Error [RollupError]: Unterminated regexp literal in /w/worktrees/a/src/odin.js" } });
    const calls: string[] = [];
    const lines = await distillLessons(ledger, deps(answer(calls)));
    expect(lines).toHaveLength(3);
    expect(calls).toHaveLength(3);
    expect(calls[0]).toContain("Unterminated regexp literal in src/odin.js");
    const stored = listLessons(ledger);
    expect(stored.map((l) => l.sourceItemIds)).toEqual([["a"], ["a"], ["e"]]);
    expect(stored[0]).toMatchObject({ status: "candidate" });
    expect(stored[0]?.matchText).toContain("ctx code");
    expect(stored[0]?.matchText).toContain("+a");
    const ev = listEvents(ledger, "night-1").find((e) => e.type === "lesson_distilled");
    expect(ev?.detail).toMatchObject({ rule: "S1", reason: "BUILD_FAIL", sources: ["a"], inputTokens: 1_000_000, costUsd: 2 });
    expect(await distillLessons(ledger, deps(answer(calls)))).toHaveLength(0);
    expect(calls).toHaveLength(3);
  });

  it("fetches new issues once for an old attempt, leaving out the original issues", async () => {
    seed("a", { reason: "NEW_SONAR_ISSUES", prNumber: 7 });
    step("a", "claimed", { issues: [{ rule: "S1", file: "f.ts", line: 5, message: "orig" }] });
    step("a", "sonar_checked", { newSonarIssues: 1, targetIssuesPresent: 0 });
    const asked: [string, number][] = [];
    const sonar = {
      pullRequestNewIssues(key: string, pr: number) {
        asked.push([key, pr]);
        return Promise.resolve([
          { key: "1", rule: "S1", severity: "", type: "", component: "", file: "f.ts", line: 6, message: "orig" },
          { key: "2", rule: "S9", severity: "", type: "", component: "", file: "f.ts", line: 90, message: "fresh problem" },
        ]);
      },
    };
    const calls: string[] = [];
    await distillLessons(ledger, deps(answer(calls), { sonar, projectKey: "proj" }));
    expect(asked).toEqual([["proj", 7]]);
    expect(calls[0]).toContain("S9: fresh problem");
    expect(calls[0]).not.toContain("S1: orig");
  });

  it("falls back to the count sentence when the fetch fails or there is no client", async () => {
    seed("a", { reason: "NEW_SONAR_ISSUES", prNumber: 7 });
    step("a", "sonar_checked", { newSonarIssues: 2, targetIssuesPresent: 0 });
    const failing = { pullRequestNewIssues: () => Promise.reject(new Error("gone")) };
    const calls: string[] = [];
    await distillLessons(ledger, deps(answer(calls), { sonar: failing, projectKey: "proj" }));
    expect(calls[0]).toContain("SonarQube reported 2 new issues in the changed code.");
    seed("b", { reason: "NEW_SONAR_ISSUES" });
    step("b", "sonar_checked", { newSonarIssues: 3, targetIssuesPresent: 0 });
    await distillLessons(ledger, deps(answer(calls)));
    expect(calls[1]).toContain("SonarQube reported 3 new issues");
  });

  it("uses stored new issues without calling SonarQube", async () => {
    seed("a", { reason: "NEW_SONAR_ISSUES", prNumber: 7 });
    step("a", "sonar_checked", { newSonarIssues: 1, targetIssuesPresent: 0, newIssues: [{ rule: "S2", message: "kept msg", line: 3 }] });
    const sonar = { pullRequestNewIssues: () => Promise.reject(new Error("must not be called")) };
    const calls: string[] = [];
    await distillLessons(ledger, deps(answer(calls), { sonar, projectKey: "proj" }));
    expect(calls[0]).toContain("S2: kept msg");
  });

  it("records an event and skips on model error or bad answer", async () => {
    seed("a");
    await distillLessons(ledger, deps(() => Promise.reject(new Error("down"))));
    await distillLessons(ledger, deps(() => Promise.resolve({ text: "", inputTokens: 1, outputTokens: 1 })));
    expect(listLessons(ledger)).toHaveLength(0);
    const kinds = listEvents(ledger, "night-1").filter((e) => e.type === "lesson_failed").map((e) => (e.detail as { kind: string }).kind);
    expect(kinds).toEqual(["model_error", "bad_answer"]);
  });

  it("retires lessons with a note and an event, keeping the rows", () => {
    insertLesson(ledger, { id: "l1", ruleKey: "S1", reasonCode: "R", text: "t", sourceItemIds: ["a"] });
    expect(retireLessons(ledger, ["l1", "nope"], "too vague", "night-1")).toEqual(["nope"]);
    expect(listLessons(ledger)).toHaveLength(1);
    expect(listLessons(ledger)[0]).toMatchObject({ status: "retired", statusNote: "too vague" });
    expect(listEvents(ledger, "night-1").some((e) => e.type === "lesson_retired")).toBe(true);
  });

  describe("memory step", () => {
    const ctx = (itemId: string): StepContext => ({ ledger, itemId, attempt: 1, runId: "night-1", prior: () => null });
    const input = (withMemory: boolean) => ({ withMemory, ruleKey: "S1", file: "f.ts", issueMessages: [], context: "alpha beta", lessonsMode: "promoted" as const });
    beforeEach(() => {
      insertItem(ledger, { id: "orig", runId: "night-1", ruleKey: "S1", file: "f.ts" });
      insertItem(ledger, { id: "copy", runId: "night-1", ruleKey: "S1", file: "f.ts", benchOf: "orig" });
      insertItem(ledger, { id: "other", runId: "night-1", ruleKey: "S1", file: "f.ts" });
      insertLesson(ledger, { id: "fromOrig", ruleKey: "S1", reasonCode: "R", text: "t", sourceItemIds: ["orig"], matchText: "alpha beta" });
      insertLesson(ledger, { id: "fromX", ruleKey: "S1", reasonCode: "R", text: "t", sourceItemIds: ["x"], matchText: "alpha beta" });
      insertLesson(ledger, { id: "unrelated", ruleKey: "S1", reasonCode: "R", text: "t", sourceItemIds: ["y"], matchText: "banana cherry" });
      for (const id of ["fromOrig", "fromX", "unrelated"]) setLessonStatus(ledger, id, "promoted", null);
    });
    it("stores chosen lessons with scores, leaving out the bench original's", async () => {
      const r = await runMemoryStep(ctx("copy"), input(true));
      expect(r.lessonIds).toEqual(["fromX"]);
      expect(r.lessonScores?.[0]?.id).toBe("fromX");
      expect(r.lessonScores?.[0]?.score).toBeGreaterThan(0);
      const ev = listEvents(ledger, "night-1").find((e) => e.type === "memory_retrieved");
      expect((ev?.detail as { lessonIds: string[] }).lessonIds).toEqual(["fromX"]);
    });
    it("queries lessons with the flagged lines when lessonContext is given", async () => {
      insertLesson(ledger, { id: "deep", ruleKey: "S1", reasonCode: "R", text: "t", sourceItemIds: ["z"], matchText: "zebra quokka" });
      setLessonStatus(ledger, "deep", "promoted", null);
      const header = `${"license header ".repeat(300)}`;
      const base = { ...input(true), context: header };
      const without = await runMemoryStep(ctx("other"), base);
      expect(without.lessonIds).toBeUndefined();
      const withLines = await runMemoryStep(ctx("copy"), { ...base, lessonContext: "42: zebra quokka()" });
      expect(withLines.lessonIds).toEqual(["deep"]);
    });
    it("records withheld lessons for the without arm", async () => {
      const r = await runMemoryStep(ctx("other"), input(false));
      expect(r.lessonIds).toBeUndefined();
      expect(r.withheldLessonIds?.sort()).toEqual(["fromOrig", "fromX"]);
      expect(r.withheldLessonScores).toHaveLength(2);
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
