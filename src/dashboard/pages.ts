import type {
  AttemptView,
  BenchEntry,
  EventView,
  FinalResult,
  ItemDetail,
  NowPanel,
  Overview,
  RepairSummary,
  RunDetail,
  RunRow,
  Scope,
  StepView,
  TouchPoints,
  TouchRow,
} from "./data.js";
import { rate } from "./data.js";
import {
  askHref,
  badge,
  barChart,
  fixed,
  html,
  itemHref,
  link,
  pct,
  prLink,
  runHref,
  table,
  time,
  verdictBadge,
  type Bar,
  type Column,
  type PageParts,
  type SafeHtml,
  type Tone,
} from "./html.js";

const NIGHTS_SHOWN = 14;
const TOP_FILES = 8;

interface Live {
  src: string;
  k: string;
  f?: string;
}

const liveAttrs = (live: Live | undefined): SafeHtml =>
  live === undefined ? html`` : html` data-src="${live.src}" data-k="${live.k}" data-f="${live.f ?? ""}"`;

function card(label: string, value: unknown, tone: Tone | "" = "", live?: Live): SafeHtml {
  return html`<div class="card"><div class="k">${label}</div><div class="v ${tone}"${liveAttrs(live)}>${value}</div></div>`;
}

const span = (value: unknown, live: Live): SafeHtml => html`<span${liveAttrs(live)}>${value ?? "–"}</span>`;

function scopeToggle(base: string, scope: Scope): SafeHtml {
  const opt = (s: Scope, text: string): SafeHtml =>
    s === scope ? html`<strong>${text}</strong>` : link(s === "live" ? base : `${base}?bench=1`, text);
  return html`<p class="toggle">${opt("live", "Live runs only")}${opt("all", "Include bench runs")}</p>`;
}

const askLink = (question: string): SafeHtml => html`<p>${link(askHref(question), "Ask about this")}</p>`;

const reasonCell = (code: string | null): SafeHtml => (code === null ? html`<span class="muted">–</span>` : html`<code>${code}</code>`);
const num = <T>(head: string, cell: (row: T) => unknown): Column<T> => ({ head, cell, num: true });
const col = <T>(head: string, cell: (row: T) => unknown): Column<T> => ({ head, cell });

const EVENT_COLUMNS: Column<EventView>[] = [
  col("time", (e) => time(e.tsUtc)),
  col("run", (e) => (e.runId === null ? "" : link(runHref(e.runId), e.runId))),
  col("type", (e) => e.type),
  col("item", (e) => (e.itemId === null ? "" : link(itemHref(e.itemId), e.itemId))),
  num("attempt", (e) => e.attempt),
  col("step", (e) => e.step),
  col("detail", (e) => e.detail),
];

export const eventsTable = (events: readonly EventView[], id?: string): SafeHtml =>
  table(EVENT_COLUMNS, events, "No events yet.", id);

function nowPanel(now: NowPanel): SafeHtml {
  const s = (k: string, value: unknown, f?: string): SafeHtml => span(value, { src: "now", k, f });
  return html`<section id="now"><h2>Now</h2><dl class="facts">
<dt>Crew</dt><dd>${s("alive", now.alive ? "looks alive" : "no recent events", "alive")}</dd>
<dt>Running</dt><dd>${s("run.runId", now.run?.runId)}</dd>
<dt>Item</dt><dd>${s("current.itemId", now.current?.itemId)}</dd>
<dt>Rule</dt><dd>${s("current.ruleKey", now.current?.ruleKey)}</dd>
<dt>File</dt><dd>${s("current.file", now.current?.file)}</dd>
<dt>Attempt</dt><dd>${s("current.attempt", now.current?.attempt)}</dd>
<dt>Step</dt><dd>${s("current.step", now.current?.step)}</dd>
<dt>Last event (UTC)</dt><dd>${s("lastEventUtc", now.lastEventUtc)}</dd>
</dl><h3>Last ${now.events.length} events</h3>${eventsTable(now.events, "events")}</section>`;
}

function rateBars(o: Overview): Bar[] {
  const t = o.tally;
  const share = (n: number): number => (rate(n, t.tried) ?? 0) * 100;
  return [
    { label: "first try", segments: [{ value: share(t.firstTryKept), tone: "kept" }], note: pct(t.firstTryKeptRate) },
    {
      label: "final, after repair",
      segments: [
        { value: share(t.firstTryKept), tone: "kept" },
        { value: share(t.repairedKept), tone: "repaired" },
      ],
      note: pct(t.finalKeptRate),
    },
  ];
}

const keptRejectedBar = (label: string, kept: number, rejected: number): Bar => ({
  label,
  segments: [
    { value: kept, tone: "kept" },
    { value: rejected, tone: "rejected" },
  ],
  note: `${kept} / ${kept + rejected}`,
});

export function homePage(o: Overview, now: NowPanel, touch: TouchPoints): PageParts {
  const t = o.tally;
  const ov = (k: string, f?: string): Live => ({ src: "overview", k, f });
  const body = html`<h1>Overview</h1>${scopeToggle("/", o.scope)}
<div class="cards">
${card("Live runs", o.runs.live, "", ov("runs.live"))}${card("Bench runs", o.runs.bench, "", ov("runs.bench"))}
${card("Items tried", t.tried, "", ov("tally.tried"))}${card("Kept", t.kept, "kept", ov("tally.kept"))}
${card("Rejected", t.rejected, "rejected", ov("tally.rejected"))}${card("Needed a repair", t.neededRepair, "repaired", ov("tally.neededRepair"))}
${card("First-try kept", pct(t.firstTryKeptRate), "", ov("tally.firstTryKeptRate", "pct"))}
${card("Final kept", pct(t.finalKeptRate), "kept", ov("tally.finalKeptRate", "pct"))}
</div>
<h2>Charts</h2><div class="grid">
${barChart("Kept vs rejected per night", o.nights.slice(-NIGHTS_SHOWN).map((n) => keptRejectedBar(n.runId, n.kept, n.rejected)))}
${barChart("Rejection reasons", o.rejectionReasons.map((r) => ({ label: r.code, segments: [{ value: r.count, tone: "rejected" }] })))}
${barChart("First-try vs final kept rate", t.tried === 0 ? [] : rateBars(o), 100)}
${barChart("Top touched files", touch.files.slice(0, TOP_FILES).map((f) => keptRejectedBar(f.key, f.kept, f.rejected)))}
</div>
${nowPanel(now)}
<h2>Fixes kept (${o.keptFixes.length})</h2>${table<Overview["keptFixes"][number]>(
    [
      col("item", (f: Overview["keptFixes"][number]) => link(itemHref(f.itemId), f.itemId)),
      col("run", (f) => link(runHref(f.runId), f.runId)),
      col("rule", (f) => html`<code>${f.ruleKey}</code>`),
      col("file", (f) => f.file),
      num("attempts", (f) => f.attempts),
      num("PR", (f) => prLink(f.prNumber, f.prUrl)),
    ],
    o.keptFixes,
    "No fixes kept yet.",
  )}
<h2>Rejection reasons</h2>${table<Overview["rejectionReasons"][number]>(
    [col("reason", (r: Overview["rejectionReasons"][number]) => reasonCell(r.code)), col("meaning", (r) => r.sentence), num("items", (r) => r.count)],
    o.rejectionReasons,
    "No rejections.",
  )}`;
  return { title: "Overview", active: "overview", body };
}

const runEnd = (r: RunRow): SafeHtml => (r.endedUtc === null ? html`<span class="muted">open</span>` : time(r.endedUtc));

const RUN_COLUMNS: Column<RunRow>[] = [
  col("run", (r) => link(runHref(r.runId), r.runId)),
  col("kind", (r) => (r.group === "bench" ? html`${r.kind} <span class="muted">(bench)</span>` : r.kind)),
  col("started (UTC)", (r) => time(r.startedUtc)),
  col("ended (UTC)", runEnd),
  num("tried", (r) => r.tried),
  num("kept", (r) => r.kept),
  num("rejected", (r) => r.rejected),
  num("needed repair", (r) => r.repaired),
  num("kept after repair", (r) => r.keptAfterRepair),
  num("kept rate", (r) => pct(rate(r.kept, r.tried))),
];

export function runsPage(runs: readonly RunRow[]): PageParts {
  return { title: "Runs", active: "runs", body: html`<h1>Runs</h1>${table(RUN_COLUMNS, runs, "No runs yet.")}` };
}

export function runPage(d: RunDetail): PageParts {
  const r = d.run;
  const body = html`<h1>Run ${r.runId}</h1>${askLink(`What happened in run ${r.runId}?`)}<dl class="facts">
<dt>Kind</dt><dd>${r.kind}</dd><dt>Started (UTC)</dt><dd>${time(r.startedUtc)}</dd><dt>Ended (UTC)</dt><dd>${runEnd(r)}</dd>
<dt>Last event (UTC)</dt><dd>${time(r.lastEventUtc)}</dd>
<dt>Tried / kept / rejected</dt><dd>${r.tried} / ${r.kept} / ${r.rejected}</dd><dt>Needed a repair</dt><dd>${r.repaired}</dd>
<dt>Kept after repair</dt><dd>${r.keptAfterRepair}</dd>
</dl><h2>Items (${d.items.length})</h2>${table<RunDetail["items"][number]>(
    [
      col("item", (i: RunDetail["items"][number]) => link(itemHref(i.id), i.id)),
      col("rule", (i) => html`<code>${i.ruleKey}</code>`),
      col("file", (i) => i.file),
      num("attempts", (i) => i.attempts),
      col("final", (i) => verdictBadge(i.verdict, i.attempts)),
      col("reason", (i) => reasonCell(i.verdict === "KEEP" ? null : i.reasonCode)),
      num("PR", (i) => prLink(i.prNumber, i.prUrl)),
    ],
    d.items,
    "No items in this run.",
  )}`;
  return { title: `Run ${r.runId}`, active: "run", body };
}

const STEP_COLUMNS: Column<StepView>[] = [
  col("step", (s) => s.step),
  col("status", (s) => s.status),
  col("started (UTC)", (s) => time(s.startedUtc)),
  col("finished (UTC)", (s) => time(s.finishedUtc)),
  num("seconds", (s) => fixed(s.seconds, 1)),
  col("result", (s) => [
    s.summary,
    s.outputs.map((o) => html`<details><summary>${o.name} output</summary><pre>${o.tail}</pre></details>`),
  ]),
];

const runCell = (runId: string | null): SafeHtml => (runId === null ? html`<span class="muted">–</span>` : link(runHref(runId), runId));

function attemptSection(a: AttemptView): SafeHtml {
  const verdict = verdictBadge(a.verdict, a.verdict === null ? 1 : a.attempt);
  return html`<section class="attempt"><h3>Attempt ${a.attempt}${a.attempt > 1 ? html` ${badge("repaired", "repair")}` : ""} ${verdict}</h3>
<dl class="facts"><dt>Worked in run</dt><dd>${runCell(a.runId)}</dd><dt>Reason</dt><dd>${reasonCell(a.reasonCode)}</dd><dt>PR</dt><dd>${prLink(a.prNumber, a.prUrl)}</dd>
<dt>Lines changed</dt><dd>${a.linesChanged ?? "–"}</dd></dl>
${table(STEP_COLUMNS, a.steps, "No steps recorded.")}
<h3>Lessons shown (${a.lessons.length})</h3>${
    a.lessons.length === 0
      ? html`<p class="muted">None.</p>`
      : html`<ul>${a.lessons.map((l) => html`<li><code>${l.id}</code> <span class="muted">(${l.status})</span> ${l.text}</li>`)}</ul>`
  }
${a.diff === null ? html`<p class="muted">No diff stored.</p>` : html`<details open><summary>Diff</summary><pre>${a.diff}</pre></details>`}
</section>`;
}

/** The final verdict of an item, with the reason when it was not kept. */
const finalCell = (f: FinalResult): SafeHtml[] => [
  verdictBadge(f.verdict, f.attempts),
  f.verdict === null || f.verdict === "KEEP" ? html`` : html` ${reasonCell(f.reasonCode)}`,
];

const COPY_COLUMNS: Column<ItemDetail["copies"][number]>[] = [
  col("copy", (c) => link(itemHref(c.id), c.id)),
  col("label", (c) => c.label ?? "–"),
  col("arm", (c) => c.arm ?? "–"),
  num("attempts", (c) => c.attempts),
  col("final", finalCell),
];

export function itemPage(d: ItemDetail): PageParts {
  const i = d.item;
  const o = d.original;
  const body = html`<h1>Item ${i.id}</h1>${askLink(`What happened on item ${i.id}?`)}<dl class="facts">
<dt>Rule</dt><dd><code>${i.ruleKey}</code></dd><dt>File</dt><dd>${i.file}</dd>
<dt>Issue keys</dt><dd>${i.issueKeys.length === 0 ? "–" : i.issueKeys.join(", ")}</dd>
<dt>Status</dt><dd>${i.status}</dd><dt>Severity</dt><dd>${i.severity ?? "–"}</dd>
<dt>Scouted in</dt><dd>${runCell(i.scoutedIn)}</dd>
${o === null ? "" : html`<dt>Copy of</dt><dd>${link(itemHref(o.id), o.id)} <span class="muted">${i.benchLabel ?? ""} ${i.benchArm ?? ""}</span></dd><dt>Original's final</dt><dd>${finalCell(o)}</dd>`}
</dl>
${d.copies.length === 0 ? "" : html`<h2>Bench and repair copies (${d.copies.length})</h2>${table(COPY_COLUMNS, d.copies)}`}
<h2>Attempts (${d.attempts.length})</h2>${d.attempts.length === 0 ? html`<p class="muted">Not tried yet.</p>` : d.attempts.map(attemptSection)}
${d.closeout === null ? "" : html`<h2>Closeout</h2>${table(STEP_COLUMNS, [d.closeout])}`}
<h2>Events (${d.events.length})</h2>${eventsTable(d.events)}`;
  return { title: `Item ${i.id}`, active: "item", body };
}

const interval = (low: number | undefined, high: number | undefined, scale: (v: number) => string): string =>
  low === undefined || high === undefined ? "n/a" : `${scale(low)} to ${scale(high)}`;
const points = (v: number): string => v.toFixed(1);
const share = (v: number): string => pct(v);

export function benchPage(entries: readonly BenchEntry[]): PageParts {
  const pairs = entries.filter((e) => e.kind === "pairs");
  const repairs = entries.filter((e) => e.kind === "repair");
  const errors = entries.filter((e) => e.error !== null);
  const p = (e: BenchEntry) => e.pairs;
  const r = (e: BenchEntry) => e.repair;
  const body = html`<h1>Benchmarks</h1>
<h2>Labels (${entries.length})</h2>${table<BenchEntry>(
    [col("label", (e: BenchEntry) => link(runHref(e.runId), e.label)), col("kind", (e) => (e.kind === "pairs" ? "with / without" : "repair replay")), col("started (UTC)", (e) => time(e.startedUtc))],
    entries,
    "No benchmark runs yet.",
  )}
<h2>With / without memory</h2>${table<BenchEntry>(
    [
      col("label", (e: BenchEntry) => e.label),
      col("set", (e) => p(e)?.set),
      col("lessons", (e) => p(e)?.lessons ?? "–"),
      num("n", (e) => p(e)?.n),
      num("kept with", (e) => pct(p(e)?.keptRateWith)),
      num("kept without", (e) => pct(p(e)?.keptRateWithout)),
      num("b", (e) => p(e)?.b),
      num("c", (e) => p(e)?.c),
      num("p helps", (e) => fixed(p(e)?.pHelps, 4)),
      num("p harms", (e) => fixed(p(e)?.pHarms, 4)),
      num("effect (points)", (e) => fixed(p(e)?.effect, 1)),
      num("95% interval", (e) => interval(p(e)?.interval?.low, p(e)?.interval?.high, points)),
      col("verdict", (e) => (p(e) ? html`<code>${p(e)?.verdict}</code>` : "")),
    ],
    pairs,
    "No with/without runs yet.",
  )}
<h2>Repair replay</h2>${table<BenchEntry>(
    [
      col("label", (e: BenchEntry) => e.label),
      num("corpus", (e) => r(e)?.corpus),
      num("replayed", (e) => r(e)?.overall.n),
      num("repaired", (e) => r(e)?.overall.repaired),
      num("rate", (e) => pct(r(e)?.overall.rate)),
      num("95% interval", (e) => interval(r(e)?.overall.interval?.low, r(e)?.overall.interval?.high, share)),
      col("excluded", (e) => (r(e)?.excluded ?? []).filter((x) => x.count > 0).map((x) => `${x.why} ${x.count}`).join(", ") || "–"),
    ],
    repairs,
    "No repair replay runs yet.",
  )}
${repairs.map(
  (e) => html`<h3>${e.label}: by source reason</h3>${table<RepairSummary["byReason"][number]>(
    [
      col("source reason", (x) => reasonCell(x.reason)),
      num("replayed", (x) => x.line.n),
      num("repaired", (x) => x.line.repaired),
      num("rate", (x) => pct(x.line.rate)),
      num("95% interval", (x) => interval(x.line.interval?.low, x.line.interval?.high, share)),
    ],
    e.repair?.byReason ?? [],
    "No replays.",
  )}`,
)}
${errors.length === 0 ? "" : html`<h2>Unreadable labels</h2><ul>${errors.map((e) => html`<li>${e.label}: ${e.error}</li>`)}</ul>`}`;
  return { title: "Benchmarks", active: "bench", body };
}

const touchTable = (head: string, rows: readonly TouchRow[], key: (k: string) => unknown = (k) => k): SafeHtml =>
  table<TouchRow>(
    [
      col(head, (t) => key(t.key)),
      num("tried", (t) => t.tried),
      num("kept", (t) => t.kept),
      num("rejected", (t) => t.rejected),
      num("kept rate", (t) => pct(t.keptRate)),
      num("lines changed", (t) => t.linesChanged),
    ],
    rows,
    "Nothing touched yet.",
  );

export function touchPage(t: TouchPoints): PageParts {
  const body = html`<h1>Touch points</h1>${scopeToggle("/touch", t.scope)}
<div class="grid">${barChart("Top touched files", t.files.slice(0, TOP_FILES).map((f) => keptRejectedBar(f.key, f.kept, f.rejected)))}
${barChart("Top touched directories", t.directories.slice(0, TOP_FILES).map((f) => keptRejectedBar(f.key, f.kept, f.rejected)))}</div>
<h2>Sonar rules</h2>${touchTable("rule", t.rules, (k) => html`<code>${k}</code>`)}
<h2>Directories</h2>${touchTable("directory", t.directories)}
<h2>Files</h2>${touchTable("file", t.files)}`;
  return { title: "Touch points", active: "touch", body };
}

export function notFoundPage(what: string): PageParts {
  return { title: "Not found", active: "overview", body: html`<h1>Not found</h1><p>${what}</p><p>${link("/", "Back to the overview")}</p>` };
}
