import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getRunDetail } from "../src/dashboard/data.js";
import { homePage, runPage } from "../src/dashboard/pages.js";
import { STYLE } from "../src/dashboard/styles.js";
import { usagePage } from "../src/dashboard/usage-page.js";
import { buildUsage } from "../src/dashboard/usage.js";
import { pathText, splitPath } from "../src/dashboard/viz.js";
import { closeLedger, createRun, insertItem, openLedger, recordEvent, writeOutcome, type Ledger } from "../src/ledger/db.js";

const NIGHT = "night-2026-12-18";
const BENCH = "test-bench-b1";
const COPIES = ["x-after-trial1-with", "x-after-trial1-without"];

const usage = (input: number, output: number): unknown => ({
  pricing_status: [{ provider: "bedrock", provider_profile: "p", model: "gpt-6-luna", billing: "subscription" }],
  turn: { input_tokens: input, output_tokens: output, reasoning_output_tokens: 0, cached_input_tokens: 0, estimated_usd_micros: 1000, subscription_covered_usd_micros: 1000 },
});

describe("a night with worked, scouted and bench-copy items", () => {
  let dir: string;
  let ledger: Ledger;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "d29e-"));
    mkdirSync(join(dir, ".nightshift"));
    ledger = openLedger(join(dir, ".nightshift", "ledger.sqlite"));
    createRun(ledger, NIGHT, "night");
    createRun(ledger, BENCH, "test");
    for (const id of ["live1", "live2", "scouted1"]) insertItem(ledger, { id, runId: NIGHT, ruleKey: "ts:S1", file: `src/languages/${id}.ts`, issueKeys: [id] });
    insertItem(ledger, { id: "x", runId: BENCH, ruleKey: "ts:S1", file: "src/x.ts", issueKeys: ["x"] });
    for (const id of COPIES) insertItem(ledger, { id, runId: NIGHT, ruleKey: "ts:S1", file: `src/${id}.ts`, issueKeys: [id], benchOf: "x" });
    writeOutcome(ledger, { itemId: "live1", attempt: 1, verdict: "KEEP" }, { linesChanged: 1, prNumber: 3 });
    writeOutcome(ledger, { itemId: "live2", attempt: 1, verdict: "REJECT", reasonCode: "TEST_FAIL" }, { linesChanged: 2 });
    for (const [i, id] of ["live1", "live2", "live1"].entries()) {
      recordEvent(ledger, { runId: NIGHT, itemId: id, attempt: 1, type: "model_usage", step: "fixed", detail: usage(1000 + i, 100) });
    }
    recordEvent(ledger, { runId: NIGHT, type: "report_summary", detail: { inputTokens: 50, outputTokens: 10, costUsd: 0.01, model: "rep-model" } });
  });
  afterAll(() => {
    closeLedger(ledger);
    rmSync(dir, { recursive: true, force: true });
  });

  it("lists the fixer and the reporter in the per-agent rows", () => {
    const body = String(usagePage(buildUsage(ledger, "live")).body);
    const rows = body.slice(body.indexOf("Per agent"), body.indexOf("Tokens per run"));
    expect(rows).toContain("Fixer");
    expect(rows).toContain("gpt-6-luna");
    expect(rows).toMatch(/Fixer[\s\S]*?<td[^>]*>3<\/td>/);
    expect(rows).toContain("Reporter");
    expect(rows).toContain("rep-model");
  });

  it("gives the per-agent panel its natural height instead of a share of the viewport", () => {
    const body = String(usagePage(buildUsage(ledger, "live")).body);
    expect(body).toMatch(/<section class="card"><div class="card-head"><h2>Per agent<\/h2>/);
  });

  it("lists only worked items, none of the bench copies, and puts scouted live items apart", () => {
    const d = getRunDetail(ledger, NIGHT, null)!;
    expect(d.items.filter((i) => i.attempts > 0).map((i) => i.id).sort()).toEqual(["live1", "live2"]);
    expect(d.items.map((i) => i.id).sort()).toEqual(["live1", "live2", "scouted1"]);
    expect(d.scouted.map((i) => i.id)).toEqual(["scouted1"]);
    const text = String(runPage(d).body);
    expect(text).toContain("Items (2)");
    expect(text).toContain("Scouted, not tried (1)");
    expect(text).not.toMatch(/<details[^>]*\bopen\b/);
    const items = text.slice(0, text.indexOf('<details class="card closed-out"'));
    for (const c of COPIES) expect(text).not.toContain(c);
    expect(items).not.toContain("not tried");
    expect(d.run.tried).toBe(2);
  });

  it("leaves the scouted panel out when every live item was worked", () => {
    const d = { ...getRunDetail(ledger, NIGHT, null)!, scouted: [] };
    expect(String(runPage(d).body)).not.toContain("Scouted, not tried");
  });
});

describe("layout and path text", () => {
  it("keeps the minimum heights after the rule that zeroes a card's, so they win", () => {
    expect(STYLE.indexOf(".fit>.min200{")).toBeGreaterThan(STYLE.indexOf(".fit .card{"));
  });

  it("scrolls the overview as a page, with its kept list bounded", () => {
    expect(STYLE).toMatch(/\.kept-list\{[^}]*min-height:360px;max-height:520px/);
    expect(STYLE).toMatch(/\.flow>\.min220\{min-height:220px\}/);
  });

  it("splits a path into its directory and base name", () => {
    expect(splitPath("src/languages/vbnet.js")).toEqual({ dir: "src/languages/", base: "vbnet.js" });
    expect(splitPath("vbnet.js")).toEqual({ dir: "", base: "vbnet.js" });
  });

  it("shows the base name apart, the directory muted, and the whole path in the title", () => {
    const text = String(pathText("src/languages/vbnet.js"));
    expect(text).toContain('title="src/languages/vbnet.js"');
    expect(text).toContain('<span class="dir"><bdi>src/languages/</bdi></span>');
    expect(text).toContain('<span class="base">vbnet.js</span>');
    expect(String(pathText("vbnet.js"))).not.toContain('class="dir"');
  });

  it("cuts the directory at its start and never the base name", () => {
    expect(STYLE).toMatch(/\.path \.dir\{[^}]*text-overflow:ellipsis;direction:rtl/);
    expect(STYLE).toMatch(/\.path \.base\{flex:none/);
  });

  it("renders the overview in normal flow", () => {
    const o = { scope: "live", runs: { live: 0, bench: 0 }, tally: { tried: 0, kept: 0, rejected: 0, neededRepair: 0 }, rejectionReasons: [], keptFixes: [] };
    const t = { files: [], directories: [], rules: [], scope: "live" };
    const now = { run: null, current: null };
    const text = String(homePage(o as never, now as never, t as never).body);
    expect(text).toContain('class="flow f-overview"');
    expect(text).not.toContain('class="fit');
    expect(text).toContain("kept-list");
  });
});
