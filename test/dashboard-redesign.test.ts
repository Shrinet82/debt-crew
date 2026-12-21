import { rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { askPage, SUGGESTIONS } from "../src/dashboard/ask.js";
import { buildNow, buildOverview, buildTouchPoints, getRunDetail, itemTimings, listBenchmarks, openReadOnlyLedger, type RunDetail } from "../src/dashboard/data.js";
import { activeNav, html, layout, liveText, sectionedTable, verdictWord, type PageParts } from "../src/dashboard/html.js";
import { diffBlock, homePage, nightLine, nightTicks, notFoundPage, runPage, type NightView } from "../src/dashboard/pages.js";
import { createDashboardServer } from "../src/dashboard/server.js";
import { STAGGER_ROWS, STYLE } from "../src/dashboard/styles.js";
import {
  attemptSteps,
  axisTicks,
  dotPair,
  duration,
  hbars,
  intervalBar,
  liveSteps,
  middle,
  spanMs,
  stepState,
  timeline,
} from "../src/dashboard/viz.js";
import { closeLedger, type Ledger } from "../src/ledger/db.js";
import { NIGHT_1, NIGHT_2, NOW_RUNNING, seedDashboardLedger, type SeededLedger } from "./fakes/dashboard-ledger.js";

const listen = (server: Server): Promise<string> =>
  new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
const close = (server: Server): Promise<void> =>
  new Promise((ok) => {
    server.close(() => ok());
    server.closeAllConnections();
  });

const NAV = { latestRunId: NIGHT_2, latestItemId: "e" };
const SHELL = { repo: "o/r", lastEventUtc: "2026-12-02T20:10:00.000Z", liveRunId: NIGHT_2 };
const page = (parts: Partial<PageParts>): string =>
  layout({ title: "t", active: "overview", body: html`<p>x</p>`, ...parts }, NAV, false, "n0nce", SHELL);
const count = (text: string, re: RegExp): number => text.match(re)?.length ?? 0;
const navOf = (text: string): string => /<nav>([\s\S]*?)<\/nav>/.exec(text)?.[1] ?? "";

describe("shell", () => {
  it("renders the sidebar nav with all eight entries and marks the active one", () => {
    const text = page({ active: "bench" });
    const nav = navOf(text);
    for (const [label, href] of [
      ["Overview", "/"],
      ["Live", `/runs/${NIGHT_2}`],
      ["Runs", "/runs"],
      ["Benchmarks", "/bench"],
      ["Self-improvement", "/adapt"],
      ["Touch points", "/touch"],
      ["Ask the crew", "/ask"],
      ["Reports", "/reports"],
    ]) {
      expect(nav).toContain(`href="${href}" title="${label}"`);
    }
    expect(count(nav, /<li>/g)).toBe(8);
    expect(count(nav, /aria-current="page"/g)).toBe(1);
    expect(nav).toContain('href="/bench" title="Benchmarks" aria-current="page"');
    expect(nav).not.toContain("Latest item");
  });

  it("marks Live for the live run, Runs for another run and nothing for an item or a missing page", () => {
    expect(activeNav({ active: "run", runId: NIGHT_2 }, NIGHT_2)).toBe("live");
    expect(activeNav({ active: "run", runId: NIGHT_1 }, NIGHT_2)).toBe("runs");
    expect(activeNav({ active: "item" }, NIGHT_2)).toBeNull();
    expect(activeNav({ active: "none" }, NIGHT_2)).toBeNull();
    expect(navOf(page({ active: "run", runId: NIGHT_2 }))).toContain(`href="/runs/${NIGHT_2}" title="Live" aria-current="page"`);
    expect(navOf(page({ active: "item" }))).not.toContain("aria-current");
  });

  it("shows the logo, the target repo, the breadcrumb and the live pill", () => {
    const text = page({ crumbs: [{ label: "Runs", href: "/runs" }, { label: "n<1>" }] });
    expect(text).toContain('class="logo"');
    expect(text).toContain("Debt Crew");
    expect(text).toContain(">o/r</span>");
    expect(text).toContain('<li><a href="/runs">Runs</a></li><li aria-current="page">n&lt;1&gt;</li>');
    expect(text).toContain("Idle · last run 2026-12-02 20:10");
    expect(layout({ title: "t", active: "overview", body: html`` }, NAV, true, "n", SHELL)).toContain('<span class="pill on" data-live>');
    expect(liveText(true, null)).toBe("Crew running");
    expect(liveText(false, null)).toBe("Idle");
  });

  it("disables Live before the first run and keeps one nonced script and style", () => {
    const text = layout({ title: "t", active: "overview", body: html`` }, { latestRunId: null, latestItemId: null }, false, "abc");
    expect(text).toContain('<span class="off" aria-disabled="true"');
    expect(text).toContain(">no target repo</span>");
    expect(count(text, /<script/g)).toBe(1);
    expect(count(text, /<style/g)).toBe(1);
    expect(text).toContain('<script nonce="abc">');
    expect(text).toContain('<style nonce="abc">');
    expect(text).not.toMatch(/https?:\/\//);
  });
});

describe("stylesheet", () => {
  it("is light only, never transitions everything and gates motion behind a reduced-motion guard", () => {
    expect(STYLE).not.toContain("prefers-color-scheme");
    expect(STYLE).not.toMatch(/transition:\s*all/);
    expect(STYLE).not.toMatch(/ease-in(?!-)/);
    expect(STYLE).not.toMatch(/gradient/);
    const [before, motion] = STYLE.split("@media (prefers-reduced-motion:no-preference){");
    expect(motion).toBeDefined();
    expect(before).not.toMatch(/animation|transition/);
    expect(motion).toContain("@keyframes pulse");
    expect(motion).toContain("@keyframes shimmer");
    expect(motion).toContain(`.stagger>:nth-child(${STAGGER_ROWS}){animation-delay:${(STAGGER_ROWS - 1) * 16}ms}`);
    expect(motion).not.toMatch(/@keyframes[^{]+\{[^}]*\b(width|height|top|left):/);
  });

  it("uses the locked colours", () => {
    for (const hex of ["#211912", "#6e625a", "#fff9f4", "#f6eee8", "#e6ded8", "#a55d12", "#1a7f8d", "#2f7a4a", "#b4372f"]) expect(STYLE).toContain(hex);
    expect(STYLE).toContain(":focus-visible{outline:2px solid var(--primary);outline-offset:2px");
    expect(STYLE).toContain("@media (max-width:899px)");
  });
});

describe("chart helpers", () => {
  it("cuts text in the middle and keeps the end", () => {
    expect(middle("src/a.ts", 40)).toBe("src/a.ts");
    const cut = middle("src/very/long/directory/structure/with/a/file-name.ts", 24);
    expect(cut).toHaveLength(24);
    expect(cut).toBe("src/ver…h/a/file-name.ts");
  });

  it("formats lengths of time", () => {
    expect(duration(null)).toBe("n/a");
    expect(duration(-1)).toBe("n/a");
    expect(duration(45_000)).toBe("45s");
    expect(duration(14 * 60_000 + 5_000)).toBe("14m 05s");
    expect(duration((6 * 60 + 2) * 60_000)).toBe("6h 02m");
    expect(spanMs("2026-12-01T20:00:00Z", "2026-12-01T20:01:00Z")).toBe(60_000);
    expect(spanMs(null, "2026-12-01T20:01:00Z")).toBeNull();
    expect(spanMs("x", "y")).toBeNull();
  });

  it("picks round axis times, at most eight", () => {
    const start = Date.parse("2026-12-01T20:10:00Z");
    expect(axisTicks(start, start + 6 * 3_600_000).map((t) => t.label)).toEqual(["21:00", "22:00", "23:00", "00:00", "01:00", "02:00"]);
    expect(axisTicks(start, start + 50 * 60_000).map((t) => t.label)).toEqual(["20:15", "20:30", "20:45", "21:00"]);
    expect(axisTicks(start, start)).toEqual([]);
    expect(axisTicks(start, start + 48 * 3_600_000).length).toBeLessThanOrEqual(9);
  });

  it("draws an interval bar with band, point and zero, and a dot pair", () => {
    const bar = intervalBar({ point: 0.469, low: 0.291, high: 0.653, label: "46.9%" }).value;
    expect(bar).toContain('<rect class="band" x="29.1" y="2" width="36.2" height="10"/>');
    expect(bar).toContain('<rect class="pt" x="46.3"');
    expect(bar).not.toContain('class="zero"');
    expect(intervalBar({ point: 10, low: -20, high: 40, min: -100, max: 100, label: "e" }).value).toContain('<rect class="zero" x="49.9"');
    expect(intervalBar({ point: null, low: null, high: null, label: "none" }).value).not.toMatch(/band|pt/);
    const dots = dotPair(1, 0, "with 100%, without 0%").value;
    expect(dots).toContain('<circle class="with" cx="194.0"');
    expect(dots).toContain('<circle class="without" cx="6.0"');
    expect(dots).toContain("<line ");
    expect(dotPair(null, 0.5, "x").value).not.toContain("<line ");
  });

  it("draws linked, titled timeline ticks and escapes their text", () => {
    const svg = timeline([{ ms: 50, tone: "kept", href: "/items/a", title: "a · <rule> · kept" }], 0, 100).value;
    expect(svg).toContain('<a href="/items/a"><rect class="tick kept" x="498.0"');
    expect(svg).toContain("<title>a · &lt;rule&gt; · kept</title>");
    expect(svg).not.toContain("xmlns");
    expect(timeline([{ ms: 5, tone: "rejected", href: "/", title: "t" }], 5, 5).value).toContain('x="498.0"');
  });

  it("shows horizontal bars against the largest row, or one empty line", () => {
    expect(hbars([], "Nothing.").value).toBe('<p class="empty">Nothing.</p>');
    const bars = hbars(
      [
        { label: "a", segments: [{ value: 2, tone: "kept" }], note: "2" },
        { label: "b", segments: [{ value: 1, tone: "rejected" }], note: "1" },
      ],
      "",
    ).value;
    expect(bars).toContain('<rect class="kept" x="0.0" width="100.0" height="8"/>');
    expect(bars).toContain('<rect class="rejected" x="0.0" width="50.0" height="8"/>');
  });

  it("knows how steps went, live and per attempt", () => {
    expect(liveSteps("local_checks").map((s) => s.state)).toEqual(["done", "done", "done", "current", "todo", "todo", "todo", "todo"]);
    expect(liveSteps("memory").find((s) => s.state === "current")?.name).toBe("fixed");
    expect(liveSteps(null).every((s) => s.state === "todo")).toBe(true);
    expect(stepState({ status: "done", summary: "failed TEST_FAIL" })).toBe("fail");
    expect(stepState({ status: "done", summary: "REJECT LINT_FAIL" })).toBe("fail");
    expect(stepState({ status: "interrupted", summary: "interrupted" })).toBe("fail");
    expect(stepState({ status: "skipped", summary: "skipped" })).toBe("skip");
    expect(stepState({ status: "running", summary: "running" })).toBe("current");
    expect(stepState({ status: "done", summary: "ok" })).toBe("done");
    const marks = attemptSteps([
      { step: "claimed", status: "done", summary: "ok", outputs: [], startedUtc: null, finishedUtc: null, seconds: 1.25 },
      { step: "fixed", status: "done", summary: "ok", outputs: [], startedUtc: null, finishedUtc: null, seconds: 125 },
    ]);
    expect(marks.map((m) => m.note)).toEqual(["1.3s", undefined, "2m 05s", undefined, undefined, undefined, undefined, undefined]);
    expect(marks[1]?.state).toBe("todo");
  });

  it("tints diff lines and escapes them", () => {
    const d = diffBlock("@@ -1 +1 @@\n-old\n+<b>new</b>\n--- a\n+++ b\n same\n").value;
    expect(d).toContain('<span class="hunk">@@ -1 +1 @@</span>');
    expect(d).toContain('<span class="del">-old</span>');
    expect(d).toContain('<span class="add">+&lt;b&gt;new&lt;/b&gt;</span>');
    expect(d).toContain('<span class="">--- a</span><span class="">+++ b</span><span class=""> same</span></pre>');
  });

  it("labels table sections and names verdicts", () => {
    const t = sectionedTable([{ head: "n", cell: (r: number) => r, num: true }], [{ label: "Live", rows: [1] }, { label: "Bench", rows: [] }, { label: "Other", rows: [2] }]).value;
    expect(t).toContain('<tr class="section"><th colspan="1" scope="colgroup">Live</th></tr>');
    expect(t).not.toContain("Bench");
    expect(count(t, /<tbody/g)).toBe(2);
    expect(sectionedTable([{ head: "n", cell: (r: number) => r }], [{ rows: [] }], "Empty.").value).toContain("Empty.");
    expect([verdictWord(null, 0), verdictWord(null, 1), verdictWord("KEEP", 1), verdictWord("KEEP", 2), verdictWord("REJECT", 1)]).toEqual([
      "not tried",
      "pending",
      "kept",
      "kept after repair",
      "rejected",
    ]);
  });
});

describe("pages from the seeded ledger", () => {
  let seeded: SeededLedger;
  let ledger: Ledger;
  let night: NightView;

  beforeAll(() => {
    seeded = seedDashboardLedger();
    ledger = openReadOnlyLedger(seeded.path, () => NOW_RUNNING);
    const detail = getRunDetail(ledger, NIGHT_1, "o/r") as RunDetail;
    night = { detail, timings: itemTimings(ledger, detail.items) };
  });
  afterAll(() => {
    closeLedger(ledger);
    rmSync(seeded.dir, { recursive: true, force: true });
  });

  it("reads when each item of a run started and was decided", () => {
    expect(night.timings.get("a")).toEqual({ startedUtc: "2026-12-01T20:01:00.000Z", decidedUtc: "2026-12-01T20:05:00.000Z" });
    expect(night.timings.get("b")).toEqual({ startedUtc: null, decidedUtc: "2026-12-01T20:10:00.000Z" });
    const second = getRunDetail(ledger, NIGHT_2, null) as RunDetail;
    expect(itemTimings(ledger, second.items).get("e")).toEqual({ startedUtc: "2026-12-02T20:00:00.000Z", decidedUtc: null });
  });

  it("renders the night timeline with one tick per decided item and the experiments card from data", () => {
    const body = homePage(buildOverview(ledger, "o/r"), buildNow(ledger), buildTouchPoints(ledger), { night, bench: listBenchmarks(ledger) }).body.value;
    const decided = night.detail.items.filter((i) => i.verdict !== null);
    expect(decided.map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(count(body, /class="tick /g)).toBe(decided.length);
    expect(body).toContain('<a href="/items/a"><rect class="tick repaired"');
    expect(body).toContain("<title>c · ts:S2 · rejected LINT_FAIL</title>");
    expect(nightTicks(night).map((t) => t.tone)).toEqual(["repaired", "kept", "rejected"]);
    const repair = listBenchmarks(ledger).find((e) => e.repair !== null)?.repair?.overall;
    expect(body).toContain(`Repair fixes ${((repair?.rate ?? 0) * 100).toFixed(1)}% of failed first attempts`);
    expect(body).toContain(`${repair?.repaired} of ${repair?.n}`);
    expect(body).toContain("Lessons memory:");
    expect(body).toContain(`data-run="${NIGHT_1}"`);
    expect(body).toContain(nightLine(night.detail.run, false));
    expect(body).not.toContain("<h2>Charts</h2>");
  });

  it("says how to start a night and that no benchmarks exist on an empty overview", () => {
    const body = homePage(buildOverview(ledger, null), buildNow(ledger), buildTouchPoints(ledger)).body.value;
    expect(body).toContain("No live runs yet. Start one with <code>node dist/night.js</code>.");
    expect(body).toContain("No benchmarks recorded.");
  });

  it("shows the Now card with the step stepper while a run is going", () => {
    const d = getRunDetail(ledger, NIGHT_2, null) as RunDetail;
    const body = runPage(d, { now: buildNow(ledger), timings: itemTimings(ledger, d.items), events: [], latestItemId: "e" }).body.value;
    expect(body).toContain('id="now-steps"');
    expect(body).toContain('<li class="current" data-step="fixed" aria-current="step">');
    expect(body).toContain('<li class="done" data-step="worktree">');
    expect(body).toContain(`data-run="${NIGHT_2}"`);
    expect(body).toContain('href="/items/e">Latest item</a>');
    expect(body).toContain("No events yet.");
    const done = runPage(night.detail).body.value;
    expect(done).not.toContain('id="now"');
    expect(done).not.toContain("data-run=");
  });

  it("renders a calm 404 card with a link back", () => {
    const p = notFoundPage("Nothing at /x.");
    expect(p.active).toBe("none");
    expect(p.body.value).toContain('<section class="card notfound"><h1>Not found</h1>');
    expect(p.body.value).toContain('href="/">');
  });
});

describe("Ask page", () => {
  it("renders four suggestion chips that fill the box, a skeleton while asking, and the model in the footer", () => {
    const p = askPage("fake:chat", "");
    expect(SUGGESTIONS).toEqual(["What happened last night?", "Does the repair loop work?", "Which files fail most?", "Why was the last item rejected?"]);
    expect(count(p.body.value, /<button type="button" class="suggest" data-q="/g)).toBe(4);
    for (const q of SUGGESTIONS) expect(p.body.value).toContain(`data-q="${q}">${q}</button>`);
    expect(p.body.value).toContain("Answers come only from the ledger, through read-only lookups.");
    expect(p.body.value).toContain('<span class="mono">fake:chat</span>');
    expect(p.script).toContain('querySelectorAll("[data-q]")');
    expect(p.script).toContain('ev.key === "Enter" && !ev.shiftKey');
    expect(p.script).toContain('send.textContent = "Asking…"');
    expect(p.script).toContain('"skel " + w');
    expect(askPage(null, "").body.value).not.toContain("suggest");
  });
});

describe("served pages", () => {
  let seeded: SeededLedger;
  let ledger: Ledger;
  let server: Server;
  let base: string;

  beforeAll(async () => {
    seeded = seedDashboardLedger();
    ledger = openReadOnlyLedger(seeded.path, () => NOW_RUNNING);
    server = createDashboardServer({ ledger, repo: "o/r" });
    base = await listen(server);
  });
  afterAll(async () => {
    await close(server);
    closeLedger(ledger);
    rmSync(seeded.dir, { recursive: true, force: true });
  });

  const PAGES = ["/", "/?bench=1", "/runs", `/runs/${NIGHT_1}`, `/runs/${NIGHT_2}`, "/items/a", "/items/a-b1-with", "/bench", "/touch", "/touch?bench=1", "/ask", "/nope"];

  it.each(PAGES)("serves %s with one nonced script and style, no em dash and no outside URL", async (path) => {
    const res = await fetch(base + path);
    const nonce = /script-src 'nonce-([^']+)'/.exec(res.headers.get("content-security-policy") ?? "")?.[1];
    const text = await res.text();
    expect(count(text, /<script/g)).toBe(1);
    expect(count(text, /<style/g)).toBe(1);
    expect(text).toContain(`<script nonce="${nonce}">`);
    expect(text).toContain(`<style nonce="${nonce}">`);
    expect(text).not.toContain("—");
    expect(text).not.toMatch(/\sstyle="/);
    expect(text).not.toMatch(/https?:\/\/(?!github\.com)/);
  });

  it("opens the running night from Live and marks it active there, Runs on another run", async () => {
    const live = await (await fetch(`${base}/runs/${NIGHT_2}`)).text();
    expect(navOf(live)).toContain(`href="/runs/${NIGHT_2}" title="Live" aria-current="page"`);
    expect(live).toContain("Crew running");
    const other = await (await fetch(`${base}/runs/${NIGHT_1}`)).text();
    expect(navOf(other)).toContain('href="/runs" title="Runs" aria-current="page"');
  });

  it("lists live nights first and bench runs under a quiet label", async () => {
    const text = await (await fetch(`${base}/runs`)).text();
    expect(text.indexOf("Live nights")).toBeLessThan(text.indexOf("Bench runs"));
    expect(text.indexOf(NIGHT_1)).toBeLessThan(text.indexOf("Bench runs"));
  });

  it("escapes ledger text in the item page diff and lessons", async () => {
    const text = await (await fetch(`${base}/items/a`)).text();
    expect(text).toContain('<span class="add">+const s = &#39;&lt;script&gt;alert(1)&lt;/script&gt;&#39;;</span>');
    expect(text).toContain("<blockquote>Run the &lt;tests&gt; first.");
    expect(text).toContain("Attempt 2 · repair");
  });
});
