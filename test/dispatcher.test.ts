import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ModelProvider } from "@future-agi/omega-core";
import {
  costUsd,
  errorKind,
  fallbackOrder,
  parseOrder,
  planQueue,
  stripFence,
  severityRank,
  type DispatcherDeps,
} from "../src/agents/dispatcher.js";
import { createAgentModel } from "../src/models.js";
import { configSchema } from "../src/config.js";
import {
  closeLedger,
  createRun,
  insertItem,
  listEvents,
  listPlanCandidates,
  nextItem,
  openLedger,
  type Ledger,
} from "../src/ledger/db.js";

let ledger: Ledger;
beforeEach(() => {
  ledger = openLedger(join(mkdtempSync(join(tmpdir(), "disp-")), "l.db"));
  createRun(ledger, "night-1", "night");
});
afterEach(() => closeLedger(ledger));

function add(id: string, severity: string, rule = "r:S1") {
  insertItem(ledger, { id, runId: "night-1", ruleKey: rule, file: `${id}.js`, severity, issueKeys: ["k"] });
}

function fake(respond: () => Promise<unknown> | unknown, calls: { n: number } = { n: 0 }): ModelProvider {
  return {
    id: "fake",
    supports: ["text"],
    async generate() {
      calls.n++;
      const r = await respond();
      return { content: typeof r === "string" ? r : JSON.stringify(r), usage: { inputTokens: 1_000_000, outputTokens: 500_000 } };
    },
  } as unknown as ModelProvider;
}

function deps(provider: ModelProvider, timeoutMs?: number): DispatcherDeps {
  return {
    provider,
    modelId: "bedrock:x",
    prices: { inputPerMillion: 0.06, outputPerMillion: 0.24 },
    runId: "night-1",
    targetDir: "/nonexistent",
    timeoutMs,
    fileLines: async () => 10,
  };
}

const order = (...ids: string[]) => ({ order: ids.map((id) => ({ id, reason: `why ${id}` })) });
const types = () => listEvents(ledger, "night-1").map((e) => e.type);

describe("dispatcher", () => {
  it("stores a valid order and the loop uses it", async () => {
    add("a", "MAJOR");
    add("b", "MINOR");
    add("c", "BLOCKER");
    const r = await planQueue(ledger, deps(fake(() => order("b", "a", "c"))), []);
    expect(r?.source).toBe("model");
    expect(nextItem(ledger, [])?.id).toBe("b");
    const ev = listEvents(ledger, "night-1").find((e) => e.type === "dispatcher_order")!;
    expect(JSON.stringify(ev.detail)).toContain("costUsd");
    expect((ev.detail as { costUsd: number }).costUsd).toBeCloseTo(0.18);
  });

  it.each([
    ["unknown id", () => order("a", "zzz")],
    ["repeated id", () => order("a", "a")],
    ["bad json", () => "not json"],
    ["bad shape", () => ({ nope: 1 })],
    [
      "thrown error",
      () => {
        throw new Error("boom secret");
      },
    ],
  ])("falls back on %s", async (_n, respond) => {
    add("a", "MINOR");
    add("b", "BLOCKER");
    const r = await planQueue(ledger, deps(fake(respond)), []);
    expect(r?.source).toBe("fallback");
    expect(types()).toContain("dispatcher_fallback");
    expect(nextItem(ledger, [])?.id).toBe("b");
    const ev = listEvents(ledger, "night-1").find((e) => e.type === "dispatcher_fallback")!;
    expect(JSON.stringify(ev.detail)).not.toContain("secret");
  });

  it("falls back on timeout", async () => {
    add("a", "MINOR");
    add("b", "CRITICAL");
    const slow = fake(() => new Promise((res) => setTimeout(() => res(order("a", "b")), 500)));
    const r = await planQueue(ledger, deps(slow, 20), []);
    expect(r?.errorKind).toBe("timeout");
    expect(nextItem(ledger, [])?.id).toBe("b");
  });

  it("appends missing ids and counts as valid", async () => {
    add("a", "MINOR");
    add("b", "BLOCKER");
    add("c", "MAJOR");
    const r = await planQueue(ledger, deps(fake(() => order("a"))), []);
    expect(r?.source).toBe("model");
    expect(r?.order.map((o) => o.id)).toEqual(["a", "b", "c"]);
  });

  it("reuses stored ranks without calling the model", async () => {
    add("a", "MINOR");
    add("b", "MINOR");
    const calls = { n: 0 };
    await planQueue(ledger, deps(fake(() => order("b", "a"), calls)), []);
    const again = await planQueue(ledger, deps(fake(() => order("a", "b"), calls)), []);
    expect(again).toBeNull();
    expect(calls.n).toBe(1);
  });

  it("never sends paused or benchmark items", async () => {
    add("a", "MINOR", "r:paused");
    add("b", "MINOR");
    insertItem(ledger, { id: "bench", runId: "night-1", ruleKey: "r:S1", file: "x", benchOf: "b" });
    expect(listPlanCandidates(ledger, ["r:paused"], 20).map((i) => i.id)).toEqual(["b"]);
    let sent = "";
    const provider = {
      id: "fake",
      supports: ["text"],
      async generate(req: { messages: { content: unknown }[] }) {
        sent = JSON.stringify(req);
        return { content: JSON.stringify(order("b")) };
      },
    } as unknown as ModelProvider;
    await planQueue(ledger, deps(provider), ["r:paused"]);
    expect(sent).toContain('\\"id\\":\\"b\\"');
    expect(sent).not.toContain('\\"id\\":\\"a\\"');
    expect(sent).not.toContain("bench");
  });

  it("does not store ranks without store", async () => {
    add("a", "MINOR");
    const r = await planQueue(ledger, deps(fake(() => order("a"))), [], { store: false });
    expect(r?.source).toBe("model");
    expect(types()).not.toContain("dispatcher_order");
    expect(nextItem(ledger, [])?.id).toBe("a");
  });
});

describe("pure helpers", () => {
  it("ranks severities and prices", () => {
    expect(severityRank("BLOCKER")).toBeLessThan(severityRank("INFO"));
    expect(severityRank(null)).toBeGreaterThan(severityRank("INFO"));
    expect(costUsd({ inputPerMillion: 1, outputPerMillion: 2 }, 1_000_000, 1_000_000)).toBe(3);
    expect(errorKind(new Error("x"))).toBe("model_error");
    expect(fallbackOrder([])).toEqual([]);
  });

  it("parses fenced json", () => {
    add("a", "MINOR");
    const items = listPlanCandidates(ledger, [], 20);
    expect(parseOrder("```json\n" + JSON.stringify(order("a")) + "\n```", items)).toHaveLength(1);
  });

  it("strips fences only when both are present", () => {
    expect(stripFence('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(stripFence('  ```\n{"a":1}\n```  ')).toBe('{"a":1}');
    expect(stripFence('```json{"a":1}```')).toBe('{"a":1}');
    expect(stripFence('{"a":1}')).toBe('{"a":1}');
    expect(stripFence('```json\n{"a":1}')).toBe('```json\n{"a":1}');
    expect(stripFence("```json")).toBe("```json");
    expect(stripFence("``` ```")).toBe("");
    expect(stripFence("```")).toBe("```");
  });
});

describe("createAgentModel", () => {
  const base = {
    target: { repo: "o/n", installCmd: "i", buildCmd: "b", testCmd: "t", lintCmd: "l" },
    sonar: { org: "o", targetProjectKey: "k" },
    tirion: { bin: "/x", profile: "p", model: "m" },
    workDir: "/w",
  };
  it("builds a bedrock provider and rejects others", () => {
    const cfg = configSchema.parse(base);
    expect(createAgentModel(cfg, { AWS_PROFILE: "p" }).id).toBe("bedrock:amazon.nova-lite-v1:0");
    expect(() => createAgentModel({ models: { ...cfg.models, agent: "openai:x" } }, {})).toThrow(/unsupported/);
  });
});
