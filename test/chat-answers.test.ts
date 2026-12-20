import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHAT_TOOLS, findMentions, formatRates, runChatTool, type ChatData } from "../src/agents/crew-chat.js";
import { configSchema } from "../src/config.js";
import { answerHtml } from "../src/dashboard/ask.js";
import { chatModelsOf, readChatModels, runDashboardCli, type ChatModels, type RunningDashboard } from "../src/dashboard/cli.js";
import { openReadOnlyLedger } from "../src/dashboard/data.js";
import { barChart, BODY_FONT_PX, CHART_WIDTH, layout } from "../src/dashboard/html.js";
import { closeLedger } from "../src/ledger/db.js";
import { answer, scriptedProvider } from "./fakes/chat-provider.js";
import { seedDashboardLedger, type SeededLedger } from "./fakes/dashboard-ledger.js";

const PRO = "bedrock:amazon.nova-pro-v1:0";
const PRO_PRICES = { inputPerMillion: 0.8, outputPerMillion: 3.2 };
const DEFAULTS = configSchema.shape.models.parse(undefined);

describe("tool descriptions", () => {
  it("say what each tool answers, and send repair questions to get_benchmarks", () => {
    for (const t of CHAT_TOOLS) expect(t.description.trim().length).toBeGreaterThan(40);
    const bench = CHAT_TOOLS.find((t) => t.name === "get_benchmarks")?.description ?? "";
    expect(bench).toMatch(/repair/i);
    expect(bench).toMatch(/memory/i);
    expect(CHAT_TOOLS.find((t) => t.name === "get_overview")?.description).toContain("get_benchmarks");
  });
});

describe("rates as percentages", () => {
  let seeded: SeededLedger;
  let data: ChatData;
  beforeAll(() => {
    seeded = seedDashboardLedger();
    data = { ledger: openReadOnlyLedger(seeded.path), repo: "o/r" };
  });
  afterAll(() => {
    closeLedger(data.ledger);
    rmSync(seeded.dir, { recursive: true, force: true });
  });

  it("formats overview rates with one decimal beside the counts", () => {
    const o = runChatTool(data, "get_overview") as { tally: Record<string, unknown> };
    expect(o.tally).toMatchObject({ tried: 3, kept: 2, firstTryKeptRate: "33.3%", finalKeptRate: "66.7%" });
    const touch = runChatTool(data, "get_touch_points") as { rules: { key: string; keptRate: unknown }[] };
    expect(touch.rules.find((r) => r.key === "ts:S1")?.keptRate).toBe("100.0%");
  });

  it("formats benchmark rates and the repair interval as percentages", () => {
    const rows = (runChatTool(data, "get_benchmarks") as { rows: Record<string, Record<string, unknown> | null>[] }).rows;
    const [pairs, repair] = rows;
    expect(pairs?.pairs).toMatchObject({ keptRateWith: "100.0%", keptRateWithout: "0.0%" });
    const overall = repair?.repair?.overall as { n: number; repaired: number; rate: string; interval: { low: string; high: string } };
    expect(overall).toMatchObject({ n: 1, repaired: 1, rate: "100.0%" });
    expect(overall.interval.low).toMatch(/^\d+\.\d%$/);
    expect(overall.interval.high).toBe("100.0%");
  });

  it("puts a memory effect and its interval in points, and leaves nulls and other numbers alone", () => {
    expect(formatRates({ effect: 12.345, interval: { low: -3.21, high: 20 }, n: 4, pHelps: 0.25, rate: null })).toEqual({
      effect: "12.3 points",
      interval: { low: "-3.2 points", high: "20.0 points" },
      n: 4,
      pHelps: 0.25,
      rate: null,
    });
    expect(formatRates([{ rate: 0.46875, interval: { low: 0.2908, high: 0.6534 } }])).toEqual([
      { rate: "46.9%", interval: { low: "29.1%", high: "65.3%" } },
    ]);
    expect(formatRates({ interval: { low: 1, high: 2 } })).toEqual({ interval: { low: 1, high: 2 } });
  });
});

describe("answer linker", () => {
  it("links #123 as a PR but never #7be65c372a", () => {
    const known = { runs: [], items: ["7be65c372a"], prs: [123, 7] };
    expect(findMentions("See #123 and #7be65c372a.", known).map((m) => `${m.kind}:${m.id}`)).toEqual(["pr:123", "item:7be65c372a"]);
    const out = answerHtml("See #123 and #7be65c372a.", known, "o/r").value;
    expect(out).toContain('<a href="https://github.com/o/r/pull/123" rel="noreferrer">#123</a>');
    expect(out).toContain('#<a href="/items/7be65c372a">7be65c372a</a>');
    expect(out).not.toContain("/pull/7");
  });
});

describe("chat models", () => {
  it("uses models.chat and models.chatPrices when set, and models.agent and models.prices when absent", () => {
    const base = { agent: "bedrock:a", prices: { inputPerMillion: 1, outputPerMillion: 2 } };
    expect(chatModelsOf(base)).toEqual(base);
    expect(chatModelsOf({ ...base, chat: PRO, chatPrices: PRO_PRICES })).toEqual({ agent: PRO, prices: PRO_PRICES });
    expect(chatModelsOf({ ...base, chat: PRO })).toEqual({ agent: PRO, prices: base.prices });
    expect(chatModelsOf({ ...base, chatPrices: PRO_PRICES })).toEqual({ agent: base.agent, prices: PRO_PRICES });
  });

  it("accepts the optional fields in the crew schema and rejects bad ones", () => {
    expect(configSchema.shape.models.parse({ chat: PRO, chatPrices: PRO_PRICES })).toMatchObject({ agent: DEFAULTS.agent, chat: PRO, chatPrices: PRO_PRICES });
    expect(configSchema.shape.models.safeParse({ chat: "" }).success).toBe(false);
    expect(configSchema.shape.models.safeParse({ chatPrices: { inputPerMillion: -1, outputPerMillion: 1 } }).success).toBe(false);
  });
});

describe("dashboard CLI chat config", () => {
  let seeded: SeededLedger;
  const out: string[] = [];
  const err: string[] = [];
  const seen: ChatModels[] = [];
  const cfg = (): string => join(seeded.dir, "cfg.json");
  const start = (): Promise<RunningDashboard | { exitCode: number }> =>
    runDashboardCli({
      argv: ["--port", "0", "--config", "cfg.json", "--chat"],
      env: {},
      repoRoot: seeded.dir,
      cwd: seeded.dir,
      out: (t) => out.push(t),
      err: (t) => err.push(t),
      makeProvider: (m): ModelProvider => {
        seen.push(m);
        return scriptedProvider([answer("x")], m.agent);
      },
    });
  const startOk = async (): Promise<void> => {
    const r = await start();
    if ("exitCode" in r) throw new Error(`exited ${r.exitCode}: ${err.join("")}`);
    await r.close();
  };

  beforeAll(() => {
    seeded = seedDashboardLedger();
  });
  afterAll(() => rmSync(seeded.dir, { recursive: true, force: true }));

  it("starts with a config that has no models block, using the crew schema defaults", async () => {
    writeFileSync(cfg(), JSON.stringify({ target: { repo: "o/r" } }));
    out.length = 0;
    await startOk();
    expect(seen.at(-1)).toEqual({ agent: DEFAULTS.agent, prices: DEFAULTS.prices });
    expect(out.join("")).toContain(`chat is on with model ${DEFAULTS.agent}\n`);
    expect(readChatModels(cfg())).toEqual({ agent: DEFAULTS.agent, prices: DEFAULTS.prices });
  });

  it("starts with models.chat and models.chatPrices and names the chat model", async () => {
    writeFileSync(cfg(), JSON.stringify({ models: { agent: "bedrock:lite", chat: PRO, chatPrices: PRO_PRICES } }));
    out.length = 0;
    await startOk();
    expect(seen.at(-1)).toEqual({ agent: PRO, prices: PRO_PRICES });
    expect(out.join("")).toContain(`chat is on with model ${PRO}\n`);
  });

  it("still refuses a models block the schema rejects", async () => {
    writeFileSync(cfg(), JSON.stringify({ models: { chatPrices: { inputPerMillion: "x" } } }));
    err.length = 0;
    expect(await start()).toEqual({ exitCode: 78 });
    expect(err.join("")).toContain("models.chatPrices.inputPerMillion");
  });
});

describe("chart text size", () => {
  it("draws charts at 1:1 so their text is as large as the body table text", () => {
    const svg = barChart("t", [{ label: "a", segments: [{ value: 1, tone: "kept" }] }]).value;
    expect(svg).toContain(`viewBox="0 0 ${CHART_WIDTH} 26" width="${CHART_WIDTH}" height="26"`);
    const page = layout({ title: "t", active: "overview", body: barChart("t", []) }, { latestRunId: null, latestItemId: null }, false, "n");
    expect(page).toContain(`font:${BODY_FONT_PX}px/1.45`);
    expect(page).toContain(`.chart text{fill:var(--fg);font-size:${BODY_FONT_PX}px}`);
    expect(page).not.toMatch(/\.chart text\{[^}]*font-size:(?:[0-9]|1[0-3])px/);
  });
});
