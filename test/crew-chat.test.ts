import { createHash } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  askCrew,
  chatLogLine,
  chatPrompt,
  CHAT_TOOLS,
  collectIds,
  CrewChat,
  findMentions,
  foundResult,
  MAX_ROWS,
  MAX_TEXT_CHARS,
  parseChatInput,
  runChatTool,
  type ChatData,
  type CrewChatDeps,
} from "../src/agents/crew-chat.js";
import { costUsd } from "../src/agents/dispatcher.js";
import { openReadOnlyLedger } from "../src/dashboard/data.js";
import { closeLedger, insertItem, openLedger, recordEvent, writeOutcome } from "../src/ledger/db.js";
import { answer, scriptedProvider, toolCall, toolResultsIn } from "./fakes/chat-provider.js";
import { NIGHT_1, seedDashboardLedger, type SeededLedger } from "./fakes/dashboard-ledger.js";

const PRICES = { inputPerMillion: 0.06, outputPerMillion: 0.24 };
const LONG_ITEM = "long-item";
const EXTRA_EVENTS = 60;

const sha = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

/** The seeded ledger plus an item with a long diff and many events in night 1. */
function seedWithLongData(): SeededLedger {
  const seeded = seedDashboardLedger();
  const ledger = openLedger(seeded.path, { now: () => "2026-12-01T21:00:00.000Z" });
  try {
    insertItem(ledger, { id: LONG_ITEM, runId: NIGHT_1, ruleKey: "ts:S9", file: "src/z/long.ts", issueKeys: ["ISSUE-long"] });
    writeOutcome(ledger, { itemId: LONG_ITEM, attempt: 1, verdict: "REJECT", reasonCode: "BUILD_FAIL" }, { diff: "+x\n".repeat(2_000), linesChanged: 2_000 });
    for (let i = 0; i < EXTRA_EVENTS; i++) recordEvent(ledger, { runId: NIGHT_1, type: "heartbeat", detail: { n: i } });
  } finally {
    closeLedger(ledger);
  }
  return seeded;
}

describe("crew chat", () => {
  let seeded: SeededLedger;
  let data: ChatData;
  let before: string;

  beforeAll(() => {
    seeded = seedWithLongData();
    before = sha(seeded.path);
    data = { ledger: openReadOnlyLedger(seeded.path), repo: "o/r" };
  });
  afterAll(() => {
    closeLedger(data.ledger);
    rmSync(seeded.dir, { recursive: true, force: true });
  });

  const deps = (steps: Parameters<typeof scriptedProvider>[0], extra: Partial<CrewChatDeps> = {}): CrewChatDeps => ({
    ...data,
    provider: scriptedProvider(steps),
    prices: PRICES,
    ...extra,
  });

  describe("tools", () => {
    it("offers the nine read-only tools", () => {
      expect(CHAT_TOOLS.map((t) => t.name)).toEqual([
        "get_overview",
        "get_now",
        "list_runs",
        "get_run",
        "get_item",
        "find_items",
        "get_touch_points",
        "get_benchmarks",
        "get_events",
      ]);
      expect(() => runChatTool(data, "drop_table")).toThrow(/unknown chat tool/);
    });

    it("get_overview counts live runs, or bench runs too", () => {
      const live = runChatTool(data, "get_overview") as { found: boolean; scope: string; tally: { kept: number }; keptFixes: { itemId: string; prNumber: number }[] };
      expect(live.found).toBe(true);
      expect(live.scope).toBe("live");
      expect(live.tally.kept).toBe(2);
      expect(live.keptFixes).toContainEqual(expect.objectContaining({ itemId: "a", prNumber: 11 }));
      expect(runChatTool(data, "get_overview", { includeBench: true })).toMatchObject({ scope: "all", truncated: false });
    });

    it("get_now, list_runs, get_touch_points and get_benchmarks wrap the dashboard data", () => {
      expect(runChatTool(data, "get_now")).toMatchObject({ found: true, downAfterMs: expect.any(Number) });
      const runs = runChatTool(data, "list_runs") as { rows: { runId: string }[] };
      expect(runs.rows.map((r) => r.runId)).toContain(NIGHT_1);
      const touch = runChatTool(data, "get_touch_points") as { files: { key: string }[] };
      expect(touch.files.map((f) => f.key)).toContain("src/x/a.ts");
      const bench = runChatTool(data, "get_benchmarks") as { rows: { label: string }[] };
      expect(bench.rows.map((b) => b.label)).toEqual(["b1", "r1"]);
    });

    it("get_run returns a run's items, and not found for an unknown run", () => {
      const run = runChatTool(data, "get_run", { runId: NIGHT_1 }) as { items: { id: string }[] };
      expect(run.items.map((i) => i.id)).toEqual(expect.arrayContaining(["a", "b", "c", "d"]));
      expect(runChatTool(data, "get_run", { runId: "nope" })).toEqual({ found: false, error: "not found: run nope is not in the ledger" });
    });

    it("get_item returns attempts with diffs, cuts a long diff, and not found for an unknown item", () => {
      const a = runChatTool(data, "get_item", { itemId: "a" }) as { truncated: boolean; attempts: { prNumber: number | null; diff: string | null }[] };
      expect(a.truncated).toBe(false);
      expect(a.attempts.map((x) => x.prNumber)).toEqual([null, 11]);
      const long = runChatTool(data, "get_item", { itemId: LONG_ITEM }) as { truncated: boolean; attempts: { diff: string }[] };
      expect(long.truncated).toBe(true);
      expect(long.attempts[0]?.diff.length).toBeLessThan(MAX_TEXT_CHARS + 60);
      expect(long.attempts[0]?.diff).toMatch(/\[cut; 6000 characters in all\]$/);
      expect(runChatTool(data, "get_item", { itemId: "zzz" })).toEqual({ found: false, error: "not found: item zzz is not in the ledger" });
    });

    it("find_items filters by run, rule, file, verdict and reason", () => {
      const ids = (input: Record<string, unknown>): string[] => (runChatTool(data, "find_items", input) as { items: { id: string }[] }).items.map((i) => i.id);
      expect(ids({ rule: "ts:S2" })).toEqual(expect.arrayContaining(["c", "d"]));
      expect(ids({ verdict: "KEEP", runId: NIGHT_1 }).sort()).toEqual(["a", "b"]);
      expect(ids({ verdict: "NONE", runId: NIGHT_1 })).toEqual(["d"]);
      expect(ids({ reason: "LINT_FAIL", file: "src/y/" })).toEqual(["c"]);
      const limited = runChatTool(data, "find_items", { runId: NIGHT_1, limit: 1 }) as { total: number; truncated: boolean; items: unknown[] };
      expect(limited.items).toHaveLength(1);
      expect(limited.total).toBeGreaterThan(1);
      expect(limited.truncated).toBe(true);
      expect(runChatTool(data, "find_items", { runId: "nope" })).toMatchObject({ found: false });
    });

    it("get_events lists the newest events of a run or item, capped, and not found for unknown ids", () => {
      const run = runChatTool(data, "get_events", { runId: NIGHT_1, limit: 500 }) as { rows: { type: string; runId: string }[] };
      expect(run.rows).toHaveLength(MAX_ROWS);
      expect(run.rows.every((e) => e.runId === NIGHT_1)).toBe(true);
      const item = runChatTool(data, "get_events", { itemId: "a" }) as { rows: { itemId: string }[] };
      expect(item.rows.map((e) => e.itemId)).toEqual(["a"]);
      expect(runChatTool(data, "get_events", { limit: 2 })).toMatchObject({ rows: [expect.anything(), expect.anything()] });
      expect(runChatTool(data, "get_events", { runId: "nope", itemId: "zzz" })).toEqual({ found: false, error: "not found: run nope or item zzz is not in the ledger" });
      expect(runChatTool(data, "get_events", { itemId: "zzz" })).toMatchObject({ found: false, error: expect.stringContaining("item zzz") });
    });
  });

  describe("trimming and citations", () => {
    it("caps lists at 50 rows with a total and a truncated flag", () => {
      const rows = Array.from({ length: 60 }, (_, i) => ({ i, bad: Number.NaN, gone: undefined }));
      const r = foundResult(rows) as { rows: { i: number; bad: null }[]; rowsTotal: number; truncated: boolean };
      expect(r.rows).toHaveLength(MAX_ROWS);
      expect(r.rows[0]).toEqual({ i: 0, bad: null });
      expect(r.rowsTotal).toBe(60);
      expect(r.truncated).toBe(true);
      expect(foundResult("plain")).toEqual({ found: true, value: "plain", truncated: false });
    });

    it("collects run ids, item ids and PR numbers from results", () => {
      const ids = { runs: new Set<string>(), items: new Set<string>(), prs: new Set<number>() };
      collectIds({ rows: [{ id: "i1", ruleKey: "r", runId: "run-1", prNumber: 7 }, { id: 3, itemId: "i2" }, { id: "lesson" }], copy: { benchOf: "i3" } }, ids);
      expect([...ids.runs]).toEqual(["run-1"]);
      expect([...ids.items].sort()).toEqual(["i1", "i2", "i3"]);
      expect([...ids.prs]).toEqual([7]);
    });

    it("finds whole-token mentions only, short ids only after item or in backticks", () => {
      const known = { runs: [NIGHT_1], items: ["a", "a-b1-with", "long-item"], prs: [11] };
      const found = (text: string): string[] => findMentions(text, known).map((m) => `${m.kind}:${m.id}`);
      expect(found(`In ${NIGHT_1}.`)).toEqual([`run:${NIGHT_1}`]);
      expect(found("a fix in a-b1-with and long-item.ts")).toEqual(["item:a-b1-with"]);
      expect(found("Item a, items a and `a`")).toEqual(["item:a", "item:a", "item:a"]);
      expect(found("#11, PR 11, PR #11, pull request 11, #12, #110")).toEqual(["pr:11", "pr:11", "pr:11", "pr:11"]);
      expect(findMentions("anything", { runs: [], items: [], prs: [] })).toEqual([]);
    });
  });

  describe("input", () => {
    it("checks the question and keeps the last 6 turns, each capped", () => {
      expect(parseChatInput("x")).toMatch(/JSON object/);
      expect(parseChatInput({ question: "  " })).toMatch(/non-empty/);
      expect(parseChatInput({ question: "q".repeat(501) })).toMatch(/longer than 500/);
      expect(parseChatInput({ question: "q", history: "x" })).toMatch(/array/);
      expect(parseChatInput({ question: "q", history: [{ role: "system", text: "x" }] })).toMatch(/role/);
      const history = Array.from({ length: 8 }, (_, i) => ({ role: i % 2 === 0 ? "user" : "assistant", text: `${i}`.repeat(2_000) }));
      const ok = parseChatInput({ question: " why? ", history });
      expect(ok).toMatchObject({ question: "why?" });
      if (typeof ok === "string") throw new Error(ok);
      expect(ok.history).toHaveLength(6);
      expect(ok.history[0]?.text).toBe("2".repeat(1_500));
    });

    it("puts earlier turns before the question", () => {
      expect(chatPrompt({ question: "q?", history: [] })).toBe("Question: q?");
      expect(chatPrompt({ question: "q?", history: [{ role: "user", text: "hi" }, { role: "assistant", text: "hello" }] })).toBe(
        "Earlier in this conversation:\nPerson: hi\nGuide: hello\n\nQuestion: q?",
      );
    });
  });

  describe("asking", () => {
    it("runs a scripted conversation through Omega's tool loop and returns citations, tool calls and usage", async () => {
      const d = deps([toolCall("get_item", { itemId: "a" }), answer(`Item \`a\` was kept after a repair as PR #11 in run ${NIGHT_1}. Item zzz is not known.`)]);
      const r = await askCrew(d, { question: "What happened on item a?", history: [] });
      expect(r.error).toBeNull();
      expect(r.answer).toContain("PR #11");
      expect(r.citations).toEqual({ runs: [NIGHT_1], items: ["a"], prs: [11] });
      expect(r.toolCalls).toEqual([{ name: "get_item", input: { itemId: "a" } }]);
      expect(r.usage).toEqual({ inputTokens: 300, outputTokens: 50, costUsd: costUsd(PRICES, 300, 50) });
      const requests = (d.provider as ReturnType<typeof scriptedProvider>).requests;
      expect(requests[0]?.tools.map((t) => t.name)).toHaveLength(12);
      expect(JSON.stringify(requests[0]?.messages)).toContain("Debt Crew's guide");
      expect(toolResultsIn(requests[1])[0]).toMatchObject({ found: true, item: { id: "a", runId: NIGHT_1 } });
    });

    it("hands a not-found result to the model instead of failing", async () => {
      const d = deps([toolCall("get_run", { runId: "nope" }), answer("The ledger has no run nope.")]);
      const r = await askCrew(d, { question: "What about run nope?", history: [] });
      expect(r.error).toBeNull();
      expect(r.citations).toEqual({ runs: [], items: [], prs: [] });
      expect(toolResultsIn((d.provider as ReturnType<typeof scriptedProvider>).requests[1])[0]).toMatchObject({ found: false });
    });

    it("stops after 8 tool calls with a clear error answer", async () => {
      const r = await askCrew(deps([toolCall("get_now")]), { question: "loop", history: [] });
      expect(r.error).toBe("tool_limit");
      expect(r.answer).toMatch(/more than 8 ledger lookups/);
      expect(r.toolCalls).toHaveLength(8);
      expect(r.citations).toEqual({ runs: [], items: [], prs: [] });
    });

    it("stops at the timeout with a clear error answer", async () => {
      const hang = (): Promise<never> => new Promise(() => undefined);
      const r = await askCrew(deps([hang], { timeoutMs: 50 }), { question: "slow", history: [] });
      expect(r.error).toBe("timeout");
      expect(r.answer).toMatch(/longer than 0 seconds/);
    });

    it("answers a model failure or an empty answer with an error answer", async () => {
      const fail = (): never => {
        throw new Error("bedrock down");
      };
      expect((await askCrew(deps([fail]), { question: "q", history: [] })).error).toBe("model_error");
      const empty = await askCrew(deps([answer("  ")]), { question: "q", history: [] });
      expect(empty.error).toBe("model_error");
      expect(empty.answer).toMatch(/could not answer/);
    });

    it("answers one question at a time and logs each without its text", async () => {
      let release = (): void => undefined;
      const gate = new Promise<void>((ok) => (release = ok));
      const logs: string[] = [];
      const chat = new CrewChat(deps([async () => (await gate, answer(`Night ${NIGHT_1} kept fixes.`))], { log: (l) => logs.push(l) }));
      expect(chat.modelId).toBe("fake:chat");
      const first = chat.tryAsk({ question: "secret question one", history: [] });
      expect(chat.busy).toBe(true);
      expect(chat.tryAsk({ question: "two", history: [] })).toBeNull();
      release();
      expect((await first)?.error).toBeNull();
      expect(chat.busy).toBe(false);
      expect(logs).toEqual(["ask: tools=none calls=0 inputTokens=200 outputTokens=40 costUsd=0.000022 error=none"]);
      expect(logs.join("")).not.toContain("secret");
    });

    it("writes tool names, tokens and cost in the log line", () => {
      const line = chatLogLine({
        answer: "x",
        citations: { runs: [], items: [], prs: [] },
        toolCalls: [{ name: "get_item", input: { itemId: "a" } }, { name: "get_now", input: {} }],
        usage: { inputTokens: 1, outputTokens: 2, costUsd: 0.5 },
        error: "timeout",
      });
      expect(line).toBe("ask: tools=get_item,get_now calls=2 inputTokens=1 outputTokens=2 costUsd=0.500000 error=timeout");
    });

    it("leaves the ledger file unchanged", () => {
      expect(sha(seeded.path)).toBe(before);
      expect(data.ledger.db.readonly).toBe(true);
    });
  });
});
