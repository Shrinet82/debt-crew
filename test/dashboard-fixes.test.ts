import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getItemDetail, listBenchmarks, openReadOnlyLedger, type AttemptView, type ItemDetail } from "../src/dashboard/data.js";
import { html, layout } from "../src/dashboard/html.js";
import { benchPage, itemCrumbs, itemPage } from "../src/dashboard/pages.js";
import { STYLE } from "../src/dashboard/styles.js";
import { intervalFigure, TICK_MAX_ROWS, TICK_MIN_GAP, tickRows, timeline, timelineCaption, vsLabel } from "../src/dashboard/viz.js";
import { closeLedger, type Ledger } from "../src/ledger/db.js";
import { NIGHT_2, NOW_RUNNING, seedDashboardLedger, type SeededLedger } from "./fakes/dashboard-ledger.js";

const count = (text: string, re: RegExp): number => text.match(re)?.length ?? 0;

const attempt = (n: number, runId: string | null): AttemptView => ({
  attempt: n,
  runId,
  verdict: null,
  reasonCode: null,
  prNumber: null,
  prUrl: null,
  linesChanged: null,
  diff: null,
  steps: [],
  lessons: [],
});

const detail = (attempts: AttemptView[], runId = "", scoutedIn = "scout-1"): Pick<ItemDetail, "item" | "attempts"> => ({
  item: {
    id: "7be65c372a",
    runId,
    scoutedIn,
    ruleKey: "ts:S1",
    file: "a.ts",
    issueKeys: [],
    status: "done",
    severity: null,
    benchOf: null,
    benchLabel: null,
    benchArm: null,
  },
  attempts,
});

describe("item breadcrumb", () => {
  it("has three segments with the run that last worked on the item", () => {
    const crumbs = itemCrumbs(detail([attempt(1, "night-a"), attempt(2, "night-b")]));
    expect(crumbs).toEqual([
      { label: "Runs", href: "/runs" },
      { label: "night-b", href: "/runs/night-b" },
      { label: "7be65c372a" },
    ]);
  });

  it("skips attempts without a run and falls back to the item's run, then the scout run", () => {
    expect(itemCrumbs(detail([attempt(1, "night-a"), attempt(2, null)]))[1]?.label).toBe("night-a");
    expect(itemCrumbs(detail([], "night-c"))[1]?.label).toBe("night-c");
    expect(itemCrumbs(detail([attempt(1, null)]))[1]).toEqual({ label: "scout-1", href: "/runs/scout-1" });
  });

  it("renders as one line of links with only the item unlinked", () => {
    const text = layout({ title: "t", active: "item", body: html``, crumbs: itemCrumbs(detail([attempt(1, "night-a")])) }, { latestRunId: null, latestItemId: null }, false, "n");
    const ol = /<nav class="crumbs" aria-label="Breadcrumb"><ol>([\s\S]*?)<\/ol>/.exec(text)?.[1] ?? "";
    expect(count(ol, /<li/g)).toBe(3);
    expect(ol).toBe('<li><a href="/runs">Runs</a></li><li><a href="/runs/night-a">night-a</a></li><li aria-current="page">7be65c372a</li>');
  });

  it("keeps the breadcrumb on one line and out of the sidebar nav styles", () => {
    expect(STYLE).toMatch(/\.crumbs ol\{[^}]*white-space:nowrap;overflow:hidden/);
    expect(STYLE).toMatch(/\.crumbs li\{[^}]*text-overflow:ellipsis/);
    expect(STYLE).not.toMatch(/(^|[},\n])nav a[,{]/);
  });
});

describe("interval figure", () => {
  it("labels the axis with 0%, 50% and 100%, the point above it and the interval ends under the band", () => {
    const fig = intervalFigure({ point: 0.469, low: 0.291, high: 0.653, label: "46.9%" }).value;
    expect(fig).toContain('<text class="axis" x="0.0%" y="56" text-anchor="start">0%</text>');
    expect(fig).toContain('<text class="axis" x="50.0%" y="56" text-anchor="middle">50%</text>');
    expect(fig).toContain('<text class="axis" x="100.0%" y="56" text-anchor="end">100%</text>');
    expect(fig).toContain('<text class="pv" x="46.9%" y="10" text-anchor="middle">46.9%</text>');
    expect(fig).toContain('<text x="29.1%" y="40" text-anchor="end">29.1%</text>');
    expect(fig).toContain('<text x="65.3%" y="40" text-anchor="start">65.3%</text>');
    expect(fig).toContain('<rect class="band" x="29.1%" y="16" width="36.2%" height="10"/>');
    expect(fig).toContain('<title>46.9%</title>');
  });

  it("keeps labels near the ends inside the track and draws nothing for unknown values", () => {
    const edge = intervalFigure({ point: 1, low: 0.02, high: 1, label: "x" }).value;
    expect(edge).toContain('<text class="pv" x="100.0%" y="10" text-anchor="end">100.0%</text>');
    expect(edge).toContain('<text x="2.0%" y="40" text-anchor="start">2.0%</text>');
    const none = intervalFigure({ point: null, low: null, high: null, label: "none" }).value;
    expect(none).not.toMatch(/band|class="pt"|class="pv"/);
    expect(count(none, /class="axis"/g)).toBe(3);
  });
});

describe("dot plot label", () => {
  it("puts both rates on one line with vs", () => {
    expect(vsLabel(0.85, 0.95)).toBe("85.0 vs 95.0%");
    expect(vsLabel(null, 0.5)).toBe("n/a vs 50.0%");
    expect(vsLabel(0.5, null)).toBe("50.0% vs n/a");
  });

  it("reserves fixed label and value columns", () => {
    expect(STYLE).toContain(".dotplot li{display:grid;grid-template-columns:160px 200px 112px");
    expect(STYLE).toMatch(/\.dotplot \.n\{[^}]*white-space:nowrap/);
  });
});

describe("stylesheet viewport units", () => {
  it("never uses 100vh without 100dvh", () => {
    for (const m of STYLE.matchAll(/([\w-]+):100vh/g)) expect(STYLE).toContain(`${m[1]}:100vh;${m[1]}:100dvh`);
    expect(STYLE).toContain("min-height:100dvh");
    expect(STYLE).toContain("height:100dvh");
  });
});

describe("night timeline", () => {
  it("puts ticks closer than the minimum gap in different rows, at most three", () => {
    expect(tickRows([10, 11, 100, 12])).toEqual([0, 1, 0, 2]);
    expect(tickRows([10, 10 + TICK_MIN_GAP, 10 + 2 * TICK_MIN_GAP])).toEqual([0, 0, 0]);
    const crowded = tickRows([5, 5, 5, 5, 5]);
    expect(Math.max(...crowded)).toBe(TICK_MAX_ROWS - 1);
    expect(new Set(crowded.slice(0, 3)).size).toBe(3);
    expect(tickRows([])).toEqual([]);
  });

  it("draws overlapping ticks at different heights and the run's start and end at the axis ends", () => {
    const start = Date.parse("2026-12-01T19:41:00Z");
    const end = Date.parse("2026-12-02T01:05:00Z");
    const tick = (ms: number, href: string) => ({ ms, tone: "kept" as const, href, title: href });
    const svg = timeline([tick(start + 60_000, "/a"), tick(start + 61_000, "/b"), tick(start + 3_600_000, "/c")], start, end).value;
    const y = (href: string): string | undefined => new RegExp(`<a href="${href}"><rect [^>]*y="(\\d+)"`).exec(svg)?.[1];
    expect(y("/a")).not.toBe(y("/b"));
    expect(y("/a")).toBe(y("/c"));
    expect(svg).toContain('width="2" height="28"');
    expect(svg).toContain('<text class="axis edge" x="12" y="83" text-anchor="start">19:41</text>');
    expect(svg).toContain('text-anchor="end">01:05</text>');
    expect(svg).toContain('viewBox="0 0 1000 89"');
    expect(timeline([], start, end).value).toContain('viewBox="0 0 1000 60"');
  });

  it("says when the decisions happened and how long the run stayed idle after", () => {
    const at = (hm: string): number => Date.parse(`2026-12-01T${hm}:00Z`);
    expect(timelineCaption([at("19:41"), at("20:00"), at("20:15")], Date.parse("2026-12-02T01:05:00Z"))).toBe(
      "3 decisions between 19:41 and 20:15 UTC, then idle until 01:05",
    );
    expect(timelineCaption([at("20:15"), at("19:41")], at("20:20"))).toBe("2 decisions between 19:41 and 20:15 UTC");
    expect(timelineCaption([at("19:41")], at("19:42"))).toBe("1 decision at 19:41 UTC");
    expect(timelineCaption([], at("19:42"))).toBe("");
  });
});

describe("pages from the seeded ledger", () => {
  let seeded: SeededLedger;
  let ledger: Ledger;

  beforeAll(() => {
    seeded = seedDashboardLedger();
    ledger = openReadOnlyLedger(seeded.path, () => NOW_RUNNING);
  });
  afterAll(() => {
    closeLedger(ledger);
    rmSync(seeded.dir, { recursive: true, force: true });
  });

  it("renders the repair and memory cards as full-width rows with their figure beside or above the table", () => {
    const body = benchPage(listBenchmarks(ledger)).body.value;
    expect(body).not.toContain('class="cols"');
    expect(count(body, /<section class="card wide">/g)).toBe(2);
    expect(body.indexOf("<h2>Repair loop</h2>")).toBeLessThan(body.indexOf("<h2>Lessons memory</h2>"));
    expect(count(body, /<div class="split">/g)).toBe(2);
    expect(body).toContain('<div class="figure dots-fig">');
    expect(body).toMatch(/<ul class="dotplot">.*<span class="n">[\d.n/a]+ vs [\d.n/a%]+<\/span>/s);
    expect(body).toContain('<svg class="ivfig"');
  });

  it("uses the run that worked the item in its breadcrumb", () => {
    const d = getItemDetail(ledger, "a", null) as ItemDetail;
    const worked = d.attempts.findLast((a) => a.runId !== null)?.runId;
    expect(worked).toBeDefined();
    const crumbs = itemPage(d).crumbs ?? [];
    expect(crumbs).toHaveLength(3);
    expect(crumbs[1]?.label).toBe(worked);
    expect(crumbs.map((c) => c.label)).not.toContain("");
    expect(getItemDetail(ledger, "e", null)?.item.runId).toBe(NIGHT_2);
  });
});
