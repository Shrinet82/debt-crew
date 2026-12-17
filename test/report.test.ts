import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ModelProvider } from "@future-agi/omega-core";
import { checkNumbers } from "../src/agents/reporter.js";
import {
  closeLedger,
  createRun,
  insertItem,
  openLedger,
  recordEvent,
  setItemStatus,
  writeOutcome,
  type Ledger,
} from "../src/ledger/db.js";
import { buildFacts } from "../src/report/facts.js";
import { postToDiscord } from "../src/report/discord.js";
import { latestUnreportedRun, runReport } from "../src/report/run.js";
import { renderReport } from "../src/report/template.js";

let dir: string;
let ledger: Ledger;
let clock = "2026-01-01T20:00:00.000Z";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "report-"));
  clock = "2026-01-01T20:00:00.000Z";
  ledger = openLedger(join(dir, "l.db"), { now: () => clock });
  createRun(ledger, "night-1", "night");
});
afterEach(() => closeLedger(ledger));

const ev = (type: string, detail: unknown = null, extra: object = {}) =>
  recordEvent(ledger, { runId: "night-1", type, detail: detail as never, ...extra });

function fixture() {
  for (const id of ["a", "b", "c"]) insertItem(ledger, { id, runId: "night-1", ruleKey: "r:S1", file: `${id}.js` });
  writeOutcome(ledger, { itemId: "a", attempt: 1, verdict: "KEEP" }, { prNumber: 7 });
  setItemStatus(ledger, "a", "kept");
  writeOutcome(ledger, { itemId: "b", attempt: 1, verdict: "REJECT", reasonCode: "TEST_FAIL" });
  setItemStatus(ledger, "b", "rejected");
  ev("process_started");
  ev("resumed", "picked up again");
  ev("needs_you", "The fixer stopped.", { itemId: "c" });
  ev("memory_snapshot", { rows: 12, hash: "h" });
  ev("memory_retrieved", { examples: [{}, {}], snapshot: "h" });
  ev("model_usage", { input_tokens: 100, output_tokens: 50 });
  ev("dispatcher_order", { inputTokens: 10, outputTokens: 5, costUsd: 0.001 });
  ev("human_decision", { decision: "merged" });
  ev("process_exited", { code: 0 });
}

describe("buildFacts", () => {
  it("reads counts, links, reasons and usage from the ledger", () => {
    fixture();
    const f = buildFacts(ledger, "night-1", "o/r");
    expect(f).toMatchObject({
      itemsTried: 2,
      itemsKept: 1,
      itemsRejected: 1,
      keptPercent: "50%",
      resumes: 1,
      memorySnapshotRows: 12,
      memoryExamplesShown: 2,
      humanDecisions: 1,
      tirionRuns: 1,
      tirionTokens: 150,
      bedrockCalls: 1,
      bedrockTokens: 15,
      exitedCleanly: true,
      downSinceIst: null,
    });
    expect(f.keptPrs[0]!.url).toBe("https://github.com/o/r/pull/7");
    expect(f.rejectedReasons[0]).toMatchObject({ code: "TEST_FAIL", count: 1 });
    expect(f.needsYou).toEqual(["The fixer stopped."]);
  });

  it("throws for an unknown run", () => {
    expect(() => buildFacts(ledger, "nope", "o/r")).toThrow();
  });

  it("detects a crew that went down, never after a clean exit", () => {
    ev("process_started");
    clock = "2026-01-01T20:10:00.000Z";
    ev("heartbeat");
    expect(buildFacts(ledger, "night-1", "o/r", "2026-01-01T20:10:30.000Z").downSinceIst).toBeNull();
    const f = buildFacts(ledger, "night-1", "o/r", "2026-01-01T20:12:00.000Z");
    expect(f.downSinceIst).toBe("2026-01-02T01:40:00.000+05:30");
    expect(f.exitedCleanly).toBe(false);
    ev("process_exited", { code: 0 });
    expect(buildFacts(ledger, "night-1", "o/r", "2026-01-02T20:00:00.000Z").downSinceIst).toBeNull();
  });
});

describe("renderReport", () => {
  it("has every section and marks a missing summary", () => {
    fixture();
    const text = renderReport(buildFacts(ledger, "night-1", "o/r"), null);
    for (const h of ["Summary", "Kept pull requests", "Rejected items", "Crashes and resumes", "Memory", "Usage", "Needs you"]) {
      expect(text).toContain(`## ${h}`);
    }
    expect(text).toContain("Summary unavailable.");
    expect(text).toContain("pull/7");
    expect(text).not.toContain("The crew was down");
  });

  it("starts with the down line and shows a summary", () => {
    ev("process_started");
    const facts = buildFacts(ledger, "night-1", "o/r", "2026-01-02T20:00:00.000Z");
    const text = renderReport(facts, "All quiet.");
    expect(text.startsWith("The crew was down since 01:30 IST.")).toBe(true);
    expect(text).toContain("All quiet.");
  });
});

describe("checkNumbers", () => {
  const facts = { kept: 3, pct: "50%", pr: "https://x/pull/42", cost: 0.5 };
  it("accepts numbers in the facts", () => {
    expect(checkNumbers("3 kept, 50% of them, PR 42, 0.50 dollars", facts)).toBe(true);
  });
  it("drops an invented number or percentage", () => {
    expect(checkNumbers("9 kept", facts)).toBe(false);
    expect(checkNumbers("3% kept", facts)).toBe(false);
  });
  it("drops number words", () => {
    expect(checkNumbers("Three kept", facts)).toBe(false);
  });
});

function provider(text: string | Error, calls = { n: 0 }): ModelProvider {
  return {
    id: "fake",
    supports: ["text"],
    async generate() {
      calls.n++;
      if (text instanceof Error) throw text;
      return { content: text, usage: { inputTokens: 100, outputTokens: 20 } };
    },
  } as unknown as ModelProvider;
}

const prices = { inputPerMillion: 1, outputPerMillion: 1 };
const URL_SECRET = "https://discord.test/api/webhooks/1/SECRET-TOKEN";

function fakeFetch(ok = true, calls: { url: string; body: string }[] = []): typeof fetch {
  return (async (url: URL, init: RequestInit) => {
    calls.push({ url: String(url), body: String(init.body) });
    return { ok, json: async () => ({ id: "m1" }) } as Response;
  }) as unknown as typeof fetch;
}

describe("runReport", () => {
  it("keeps a valid summary and posts to Discord once", async () => {
    fixture();
    const calls: { url: string; body: string }[] = [];
    const deps = {
      provider: provider("2 items tried, 1 kept."),
      modelId: "bedrock:x",
      prices,
      repo: "o/r",
      webhookUrl: URL_SECRET,
      fetchFn: fakeFetch(true, calls),
    };
    const first = await runReport(ledger, dir, "night-1", deps);
    expect(readFileSync(first.path, "utf8")).toContain("2 items tried, 1 kept.");
    expect(first.discord).toBe("posted");
    expect(calls[0]!.url).toContain("wait=true");
    expect(JSON.parse(readFileSync(join(dir, "runs/night-1/discord.json"), "utf8"))).toEqual({ messageId: "m1" });
    const second = await runReport(ledger, dir, "night-1", deps);
    expect(second.discord).toBe("skipped_done");
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(first) + readFileSync(first.path, "utf8")).not.toContain("SECRET-TOKEN");
    const ev2 = ledger.db.prepare("SELECT detail FROM events WHERE type = 'report_summary'").get() as { detail: string };
    expect(JSON.parse(ev2.detail)).toMatchObject({ passed: true, inputTokens: 100 });
  });

  it("drops invented numbers, number words, long text and failures", async () => {
    fixture();
    for (const p of [
      provider("99 items kept."),
      provider("Two items were tried."),
      provider(Array(90).fill("word").join(" ")),
      provider(""),
      provider(new Error("boom")),
    ]) {
      const r = await runReport(ledger, dir, "night-1", { provider: p, modelId: "m", prices, repo: "o/r" });
      expect(readFileSync(r.path, "utf8")).toContain("Summary unavailable.");
      expect(r.discord).toBe("skipped_unset");
    }
  });

  it("drops the summary on timeout", async () => {
    fixture();
    const slow = {
      id: "slow",
      supports: ["text"],
      generate: () => new Promise(() => undefined),
    } as unknown as ModelProvider;
    const { writeSummary } = await import("../src/agents/reporter.js");
    const r = await writeSummary(
      ledger,
      { provider: slow, modelId: "m", prices, runId: "night-1", timeoutMs: 20 },
      buildFacts(ledger, "night-1", "o/r"),
    );
    expect(r.summary).toBeNull();
  });

  it("leaves no discord.json after an error", async () => {
    fixture();
    const base = { provider: provider("1 kept."), modelId: "m", prices, repo: "o/r", webhookUrl: URL_SECRET };
    const bad = await runReport(ledger, dir, "night-1", { ...base, fetchFn: fakeFetch(false) });
    expect(bad.discord).toBe("failed");
    const thrown = await runReport(ledger, dir, "night-1", {
      ...base,
      fetchFn: (async () => {
        throw new Error(`cannot reach ${URL_SECRET}`);
      }) as unknown as typeof fetch,
    });
    expect(thrown.discord).toBe("failed");
    expect(existsSync(join(dir, "runs/night-1/discord.json"))).toBe(false);
  });
});

describe("postToDiscord and latestUnreportedRun", () => {
  it("cuts the content to 1900 characters", async () => {
    const calls: { url: string; body: string }[] = [];
    writeFileSync(join(dir, "x"), "");
    expect(await postToDiscord(URL_SECRET, "x".repeat(5000), dir, fakeFetch(true, calls))).toBe("posted");
    expect((JSON.parse(calls[0]!.body) as { content: string }).content).toHaveLength(1900);
  });

  it("picks the latest night run without a report", async () => {
    expect(latestUnreportedRun(ledger, dir)).toBe("night-1");
    createRun(ledger, "test-1", "test");
    fixture();
    await runReport(ledger, dir, "night-1", { provider: provider("x"), modelId: "m", prices, repo: "o/r" });
    expect(latestUnreportedRun(ledger, dir)).toBeNull();
  });
});
