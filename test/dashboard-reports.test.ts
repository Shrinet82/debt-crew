import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runChatTool } from "../src/agents/crew-chat.js";
import { openReadOnlyLedger } from "../src/dashboard/data.js";
import { rangeControl } from "../src/dashboard/html.js";
import { rangeInfo, parseRange, presets } from "../src/dashboard/range.js";
import { buildReports, csvCell, nightFilename, rangeFilename, rangeMarkdown, reportCsv, reportJson } from "../src/dashboard/reports.js";
import { createDashboardServer } from "../src/dashboard/server.js";
import { STYLE } from "../src/dashboard/styles.js";
import { closeLedger, type Ledger } from "../src/ledger/db.js";
import { NIGHT_1, NIGHT_2, seedDashboardLedger, type SeededLedger } from "./fakes/dashboard-ledger.js";

interface JsonReport {
  range: { from: string | null; to: string | null };
  message?: string;
  summary: { nights: number; tried: number; kept: number; rejected: number; repairs: number; prs: number; costUsd: number };
  nights: { runId: string; night: string; items: { itemId: string }[]; facts: { itemsTried: number } }[];
}

describe("csv cells", () => {
  it("escapes quotes, commas and line breaks", () => {
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell("a\nb")).toBe('"a\nb"');
    expect(csvCell(null)).toBe("");
    expect(csvCell(12)).toBe("12");
  });

  it("guards against formula injection", () => {
    for (const bad of ["=SUM(A1)", "+1", "-1", "@cmd"]) expect(csvCell(bad)).toBe(`'${bad}`);
    expect(csvCell("=1,2")).toBe(`"'=1,2"`);
    expect(csvCell("safe=1")).toBe("safe=1");
  });
});

describe("file names", () => {
  it("names range and night downloads", () => {
    expect(rangeFilename({ from: "2026-12-15", to: "2026-12-21" }, "md")).toBe("debt-crew-report-2026-12-15_2026-12-21.md");
    expect(rangeFilename({ from: null, to: null }, "csv")).toBe("debt-crew-report-all.csv");
    expect(rangeFilename({ from: "2026-12-15", to: null }, "json")).toBe("debt-crew-report-2026-12-15_now.json");
    expect(nightFilename("night-1/../x", "md")).toBe("debt-crew-report-night-1_.._x.md");
  });
});

describe("range control markup", () => {
  it("has the wide presets, the narrow select and the 1100px rule", () => {
    const q = new URLSearchParams("from=2026-12-01&to=2026-12-02");
    const markup = rangeControl(rangeInfo("/reports", q, parseRange(q), presets("2026-12-21", null))).toString();
    expect(markup).toContain('class="seg"');
    expect(markup).toContain("data-range-select");
    for (const label of ["Last night", "Last 7 days", "Last 30 days", "All", "Custom"]) expect(markup).toContain(`>${label}</option>`);
    expect(markup).toContain("data-custom");
    expect(STYLE).toContain("@media (max-width:1099px)");
    expect(STYLE).toContain(".range:not([data-custom]) .range-custom{display:none}");
  });
});

describe("reports", () => {
  let seeded: SeededLedger;
  let ledger: Ledger;
  let server: Server;
  let base: string;
  let dataDir: string;

  beforeAll(async () => {
    seeded = seedDashboardLedger();
    ledger = openReadOnlyLedger(seeded.path);
    dataDir = mkdtempSync(join(tmpdir(), "dash-reports-"));
    server = createDashboardServer({ ledger, repo: "o/r", dataDir, now: () => new Date("2026-12-03T10:00:00.000Z") });
    base = await new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
  });
  afterAll(async () => {
    await new Promise<void>((ok) => {
      server.close(() => ok());
      server.closeAllConnections();
    });
    closeLedger(ledger);
    rmSync(seeded.dir, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  });

  const get = (path: string): Promise<Response> => fetch(base + path);
  const json = async (path: string): Promise<JsonReport> => (await get(path)).json() as Promise<JsonReport>;

  it("lists live nights newest first with the new chip", async () => {
    const text = await (await get("/reports")).text();
    expect(text).toContain("Reports");
    expect(text.indexOf(NIGHT_2)).toBeGreaterThan(-1);
    expect(text.indexOf(NIGHT_2)).toBeLessThan(text.indexOf(NIGHT_1));
    expect(text).toContain('class="chip new"');
    expect(text).not.toContain("bench-");
    expect(text).toContain("/reports/download?format=md");
  });

  it("downloads the range as json with the right headers and numbers", async () => {
    const res = await get("/reports/download?from=2026-12-02&to=2026-12-03&format=json");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="debt-crew-report-2026-12-02_2026-12-03.json"');
    const body = (await res.json()) as JsonReport;
    expect(body.nights.map((n) => n.runId)).toEqual([NIGHT_1, NIGHT_2]);
    expect(body.summary).toMatchObject({ nights: 2, tried: 3, kept: 2, rejected: 1, repairs: 2 });
    expect(body.nights[0]?.items.map((i) => i.itemId).sort()).toEqual(["a", "b", "c"]);
  });

  it("downloads markdown with the summary first, then each night in date order", async () => {
    const res = await get("/reports/download?from=2026-12-02&to=2026-12-03&format=md");
    expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(res.headers.get("content-disposition")).toContain("debt-crew-report-2026-12-02_2026-12-03.md");
    const text = await res.text();
    expect(text).toContain("## Range summary");
    expect(text).toContain("- Nights: 2");
    expect(text).toContain("- Items tried: 3");
    expect(text).toContain("- Items kept: 2");
    expect(text.indexOf("Range summary")).toBeLessThan(text.indexOf(`Morning report for ${NIGHT_1}`));
    expect(text.indexOf(`Morning report for ${NIGHT_1}`)).toBeLessThan(text.indexOf(`Morning report for ${NIGHT_2}`));
  });

  it("downloads csv with one row per item", async () => {
    const res = await get("/reports/download?from=2026-12-02&to=2026-12-02&format=csv");
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    const lines = (await res.text()).trim().split("\r\n");
    expect(lines[0]).toBe("night,run id,item id,retry of,rule,file,final verdict,reason,attempts,PR,time to fix (s),tokens,cost (USD),lines changed");
    expect(lines).toHaveLength(4);
    expect(lines.filter((l) => l.startsWith(`2026-12-02,${NIGHT_1},`))).toHaveLength(3);
  });

  it("gives an empty range a file, not a 404", async () => {
    for (const format of ["md", "csv", "json"]) {
      const res = await get(`/reports/download?from=2026-01-01&to=2026-01-02&format=${format}`);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("No nights in this range");
    }
    const page = await (await get("/reports?from=2026-01-01&to=2026-01-02")).text();
    expect(page).toContain("No nights in this range");
    expect((await json("/reports/download?from=2026-01-01&to=2026-01-02&format=json")).summary.nights).toBe(0);
  });

  it("refuses a bad format or range", async () => {
    expect((await get("/reports/download?format=xls")).status).toBe(400);
    expect((await get("/reports/download?from=nope&format=md")).status).toBe(400);
    expect((await get("/reports/download?run=nope&format=md")).status).toBe(404);
  });

  it("downloads one night matching its facts", async () => {
    const page = await get(`/reports/${NIGHT_1}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(`Morning report for ${NIGHT_1}`);
    const res = await get(`/reports/download?run=${NIGHT_1}&format=json`);
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="debt-crew-report-${NIGHT_1}.json"`);
    const body = (await res.json()) as JsonReport;
    const facts = buildReports(ledger, "o/r", { from: null, to: null }, NIGHT_1).nights[0]?.facts;
    expect(body.nights).toHaveLength(1);
    expect(body.nights[0]?.facts.itemsTried).toBe(facts?.itemsTried);
    const md = await (await get(`/reports/download?run=${NIGHT_1}&format=md`)).text();
    expect(md.startsWith(`# Morning report for ${NIGHT_1}`)).toBe(true);
    expect((await get("/reports/nope")).status).toBe(404);
  });

  it("gives the chat the same summary as the json download", async () => {
    const api = await json("/reports/download?from=2026-12-02&to=2026-12-03&format=json");
    const tool = runChatTool({ ledger, repo: "o/r" }, "get_report", { from: "2026-12-02", to: "2026-12-03" }) as { found: boolean; summary: Record<string, unknown> };
    expect(tool.found).toBe(true);
    for (const key of ["nights", "tried", "kept", "rejected", "repairs", "prs", "costUsd"] as const) expect(tool.summary[key]).toBe(api.summary[key]);
    expect(runChatTool({ ledger, repo: "o/r" }, "get_report", { from: "bad" })).toMatchObject({ error: expect.stringContaining("from must be") });
    expect(runChatTool({ ledger, repo: null }, "get_report")).toMatchObject({ found: true, summary: { nights: 2 } });
  });

  it("renders the same data through the pure helpers", () => {
    const data = buildReports(ledger, "o/r", { from: null, to: null });
    expect(rangeMarkdown(data)).toContain("## Range summary");
    expect(reportCsv(data).split("\r\n")[0]).toContain("item id");
    expect((JSON.parse(reportJson(data)) as JsonReport).summary.nights).toBe(2);
  });
});
