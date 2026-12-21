import { rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runChatTool, type ChatData } from "../src/agents/crew-chat.js";
import { parseDashboardArgs, runDashboardCli, type RunningDashboard } from "../src/dashboard/cli.js";
import {
  itemMetrics,
  listRunItemResults,
  metricsKey,
  openReadOnlyLedger,
  parseModelUsage,
  scopeKinds,
} from "../src/dashboard/data.js";
import { badge, barChart, searchBox, SVG_DEFS, verdictBadge } from "../src/dashboard/html.js";
import { createDashboardServer } from "../src/dashboard/server.js";
import { FIT_MEDIA, STYLE } from "../src/dashboard/styles.js";
import { buildUsage, percentile } from "../src/dashboard/usage.js";
import { closeLedger, openLedger, recordEvent, type Ledger } from "../src/ledger/db.js";
import { answer, rawRequest, scriptedProvider } from "./fakes/chat-provider.js";
import { NIGHT_1, seedDashboardLedger, type SeededLedger } from "./fakes/dashboard-ledger.js";

const listen = (server: Server): Promise<string> =>
  new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
const close = (server: Server): Promise<void> =>
  new Promise((ok) => {
    server.close(() => ok());
    server.closeAllConnections();
  });

const usage = (input: number, output: number, cached: number, micros: number, reasoning = 0): unknown => ({
  pricing_status: [{ provider: "bedrock", provider_profile: "p", model: "m1", billing: "subscription" }],
  turn: {
    input_tokens: input,
    output_tokens: output,
    reasoning_output_tokens: reasoning,
    cached_input_tokens: cached,
    estimated_usd_micros: micros,
    subscription_covered_usd_micros: micros,
  },
});

function seedUsage(path: string): void {
  const ledger = openLedger(path, { now: () => "2026-12-01T20:06:00.000Z" });
  try {
    const at = (itemId: string, attempt: number, detail: unknown): void =>
      recordEvent(ledger, { runId: NIGHT_1, itemId, attempt, type: "model_usage", step: "fixed", detail });
    at("a", 1, usage(1000, 200, 400, 4400, 50));
    at("a", 1, { turn: { input_tokens: 500 } });
    at("b", 1, usage(300, 100, 0, 1000));
    recordEvent(ledger, { runId: NIGHT_1, type: "report_summary", detail: { inputTokens: 50, outputTokens: 10, costUsd: 0.01, model: "rep" } });
  } finally {
    closeLedger(ledger);
  }
}

describe("verdict colours and panels", () => {
  const GREEN_RED = /#2f7a4a|#b4372f|\bgreen\b|\bred\b/i;

  it("draws verdicts in amber only, with a striped pattern for kept after repair", () => {
    const chart = String(
      barChart("v", [
        { label: "k", segments: [{ value: 1, tone: "kept" }] },
        { label: "r", segments: [{ value: 1, tone: "rejected" }] },
        { label: "x", segments: [{ value: 1, tone: "repaired" }] },
      ]),
    );
    const chips = [verdictBadge("KEEP", 1), verdictBadge("REJECT", 1), verdictBadge("KEEP", 2), badge("striped", "x")].map(String).join("");
    expect(chart + chips).not.toMatch(GREEN_RED);
    expect(chart).toContain("repaired");
    expect(String(SVG_DEFS)).toContain('<pattern id="stripes"');
    expect(chips).toContain("kept after repair");
    expect(STYLE).toContain("fill:url(#stripes)");
    expect(STYLE).toMatch(/--primary:#a55d12/);
    expect(STYLE).toMatch(/--pale:#f1d9c2;--edge:#b07848/);
  });

  it("falls back to page scrolling below 720px high", () => {
    expect(FIT_MEDIA).toContain("min-height:720px");
    expect(STYLE).toContain(FIT_MEDIA);
  });
});

describe("search, sorting and usage on a seeded ledger", () => {
  let seeded: SeededLedger;
  let ledger: Ledger;
  let server: Server;
  let base: string;
  beforeAll(async () => {
    seeded = seedDashboardLedger();
    seedUsage(seeded.path);
    ledger = openReadOnlyLedger(seeded.path);
    server = createDashboardServer({ ledger, repo: "o/r" });
    base = await listen(server);
  });
  afterAll(async () => {
    await close(server);
    closeLedger(ledger);
    rmSync(seeded.dir, { recursive: true, force: true });
  });
  const get = async (path: string): Promise<string> => (await fetch(`${base}${path}`)).text();

  it("gives pages scroll panels with a tabindex and label, and tables the client can search and sort", async () => {
    for (const path of ["/", "/runs", `/runs/${NIGHT_1}`, "/touch", "/usage", "/ask"]) {
      const page = await get(path);
      for (const m of page.matchAll(/<div class="pscroll"([^>]*)>/g)) {
        expect(m[1]).toContain('tabindex="0"');
        expect(m[1]).toMatch(/aria-label="[^"]+"/);
      }
      expect(page).toContain("pscroll");
    }
    const run = await get(`/runs/${NIGHT_1}`);
    expect(run).toContain("data-search-for=");
    expect(run).toContain("data-main");
    expect(run).toContain("data-sortable");
    expect(run).toContain("data-text=");
    expect(run).toMatch(/data-count-for="[^"]+"[^>]*>\d+ of \d+</);
    expect(run).not.toContain('class="sorter"');
    expect(run).toContain("No items match");
  });

  it("prefills ?q= and hides rows that do not match", async () => {
    const page = await get(`/runs/${NIGHT_1}?q=ISSUE-zzz`);
    expect(page).toContain('value="ISSUE-zzz"');
    expect(page).toMatch(/>0 of \d+</);
    const all = await get(`/runs/${NIGHT_1}`);
    expect(all).toMatch(/>(\d+) of \1</);
    const quoted = String(searchBox("t", "Search", { shown: 1, total: 2 }, '"><b>', true));
    expect(quoted).toContain("&quot;&gt;&lt;b&gt;");
  });

  it("works out time to fix, tokens, cost and lines changed per item, tolerating missing fields", () => {
    const rows = listRunItemResults(ledger, scopeKinds("live")).filter((r) => r.runId === NIGHT_1);
    const metrics = itemMetrics(
      ledger,
      rows.map((r) => ({ id: r.id, runId: r.runId, attempts: r.attempts, linesChanged: r.linesChanged })),
    );
    const a = metrics.get(metricsKey(NIGHT_1, "a"));
    expect(a?.tokens).toBe(1000 + 200 + 500);
    expect(a?.usage.costUsd).toBeCloseTo(0.0044);
    expect(a?.usage.cachedInputTokens).toBe(400);
    expect(a?.usage.reasoningTokens).toBe(50);
    expect(a?.linesChanged).toBe(4);
    expect(a?.timeToFixMs).toBeGreaterThan(0);
    const b = metrics.get(metricsKey(NIGHT_1, "b"));
    expect(b?.tokens).toBe(400);
    expect(b?.usage.costUsd).toBeCloseTo(0.001);
    expect(metrics.get(metricsKey(NIGHT_1, "d"))?.tokens ?? 0).toBe(0);
  });

  it("parses model usage defensively", () => {
    expect(parseModelUsage(null)).toMatchObject({ inputTokens: 0, outputTokens: 0, costUsd: 0, model: null });
    expect(parseModelUsage({ turn: { input_tokens: "x" }, pricing_status: "no" })).toMatchObject({ inputTokens: 0 });
    expect(parseModelUsage(usage(10, 5, 2, 2_000_000))).toMatchObject({ inputTokens: 10, outputTokens: 5, cachedInputTokens: 2, costUsd: 2, model: "m1", provider: "bedrock", billing: "subscription" });
  });

  it("sums usage per agent and gives cost per kept fix and the cache share", () => {
    const u = buildUsage(ledger, "o/r");
    const agent = (name: string) => u.agents.find((a) => a.agent === name);
    expect(agent("fixer")).toMatchObject({ calls: 3, inputTokens: 1800, cachedInputTokens: 400, outputTokens: 300, reasoningTokens: 50, recorded: true });
    expect(agent("fixer")?.costUsd).toBeCloseTo(0.0054);
    expect(agent("fixer")?.models).toContain("m1");
    expect(agent("reporter")).toMatchObject({ calls: 1, inputTokens: 50, outputTokens: 10 });
    expect(agent("chat")?.recorded).toBe(false);
    expect(u.summary.tokens).toBe(2160);
    expect(u.summary.costUsd).toBeCloseTo(0.0154);
    expect(u.summary.keptFixes).toBe(2);
    expect(u.summary.costPerKeptFix).toBeCloseTo(0.0077);
    expect(u.summary.cacheShare).toBeCloseTo(400 / 1850);
    expect(u.summary.subscriptionCoveredUsd).toBeCloseTo(0.0054);
    expect(u.spenders[0]?.id).toBe("a");
    expect(u.attempts.length).toBeGreaterThan(0);
  });

  it("serves the same data at /api/usage and renders the Usage page", async () => {
    const api = (await (await fetch(`${base}/api/usage`)).json()) as ReturnType<typeof buildUsage>;
    expect(api).toEqual(JSON.parse(JSON.stringify(buildUsage(ledger, "o/r"))));
    const routes = (await (await fetch(`${base}/api`)).json()) as { routes: { path: string }[] };
    expect(routes.routes.map((r) => r.path)).toContain("/api/usage");
    const page = await get("/usage?q=zzz");
    expect(page).toContain("Agents and usage");
    expect(page).toContain('href="/usage"');
    expect(page).toContain('value="zzz"');
    expect(page).toContain("not recorded");
  });

  it("answers get_usage with the same numbers", () => {
    const data: ChatData = { ledger, repo: "o/r", prices: { inputPerMillion: 0, outputPerMillion: 0 } };
    const r = runChatTool(data, "get_usage") as unknown as { summary: { tokens: number; costPerKeptFix: number }; agents: { agent: string }[] };
    expect(r.summary.tokens).toBe(2160);
    expect(r.summary.costPerKeptFix).toBeCloseTo(0.0077);
    expect(r.agents.map((a) => a.agent)).toContain("fixer");
  });

  it("computes percentiles", () => {
    expect(percentile([], 0.9)).toBeNull();
    expect(percentile([1, 2, 3, 4, 10], 0.9)).toBeGreaterThanOrEqual(4);
  });
});

describe("chat on by default", () => {
  let seeded: SeededLedger;
  const running: RunningDashboard[] = [];
  const out: string[] = [];
  const options = (argv: string[], withProvider: boolean) => ({
    argv,
    env: {},
    repoRoot: seeded.dir,
    cwd: seeded.dir,
    out: (t: string) => out.push(t),
    err: () => undefined,
    ...(withProvider ? { makeProvider: () => scriptedProvider([answer("x")], "fake:model") } : {}),
  });
  const start = async (argv: string[], withProvider: boolean): Promise<RunningDashboard> => {
    const r = (await runDashboardCli(options(argv, withProvider))) as RunningDashboard;
    running.push(r);
    return r;
  };
  const page = async (r: RunningDashboard, path: string): Promise<string> => (await fetch(new URL(path, r.url))).text();
  const ask = (r: RunningDashboard) => {
    const host = `127.0.0.1:${new URL(r.url).port}`;
    return rawRequest(r.url, { headers: { host, origin: `http://${host}`, "content-type": "application/json" }, body: JSON.stringify({ question: "q" }) });
  };
  beforeAll(() => {
    seeded = seedDashboardLedger();
    writeFileSync(join(seeded.dir, "cfg.json"), JSON.stringify({ target: { repo: "o/r" }, models: { agent: "bedrock:m", prices: { inputPerMillion: 1, outputPerMillion: 2 } } }));
  });
  afterAll(async () => {
    for (const r of running) await r.close();
    rmSync(seeded.dir, { recursive: true, force: true });
  });

  it("parses --no-chat and keeps --chat accepted", () => {
    expect(parseDashboardArgs(["--no-chat"])).toMatchObject({ noChat: true });
    expect(parseDashboardArgs([])).not.toHaveProperty("noChat");
    expect(parseDashboardArgs(["--chat"])).not.toHaveProperty("noChat");
  });

  it("turns chat on without any flag", async () => {
    const r = await start(["--port", "0", "--config", "cfg.json"], true);
    expect(out.join("")).toContain("chat is on with model");
    expect(await page(r, "/ask")).toContain("ask-form");
  });

  it("turns chat off with --no-chat and answers 503", async () => {
    const r = await start(["--port", "0", "--config", "cfg.json", "--no-chat"], true);
    const res = await ask(r);
    expect(res.status).toBe(503);
    expect(await page(r, "/ask")).toContain("Chat unavailable");
  });

  it("starts without credentials and answers 503 with the reason, never printing secrets", async () => {
    const r = await start(["--port", "0", "--config", "cfg.json"], false);
    const res = await ask(r);
    expect(res.status).toBe(503);
    expect(JSON.parse(res.body).error).toMatch(/unavailable|credentials|chat/i);
    const text = await page(r, "/ask");
    expect(text).toContain("Chat unavailable");
    expect(text).not.toContain("ask-form");
  });
});
