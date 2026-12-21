import type {
  ClosedOutItem,
  AttemptView,
  BenchEntry,
  EventView,
  FinalResult,
  ItemDetail,
  ItemMetrics,
  ItemTiming,
  NowPanel,
  Overview,
  PairsSummary,
  RunDetail,
  RunRow,
  StepView,
  TouchPoints,
  TouchRow,
} from "./data.js";
import { EMPTY_USAGE, isTried, metricsKey, rate } from "./data.js";
import { dayLabel } from "./range.js";
import type { Unseen } from "./seen.js";
import {
  attr,
  badge,
  clock,
  fixed,
  html,
  icon,
  idLink,
  itemHref,
  retryNote,
  link,
  pct,
  prLink,
  runHref,
  searchText,
  table,
  time,
  toneEdge,
  verdictBadge,
  verdictTone,
  verdictWord,
  type Column,
  type Crumb,
  type PageParts,
  type SafeHtml,
  type Segment,
  type Tone,
} from "./html.js";
import {
  askButton,
  card,
  col,
  DASH,
  fit,
  flow,
  kpi,
  listPanel,
  liveAttrs,
  liveSpan,
  metricColumns,
  num,
  pageHead,
  panel,
  reasonCell,
  scrollBox,
  segmented,
  split,
  WIDE,
  type Live,
} from "./parts.js";
import {
  attemptSteps,
  barSvg,
  dotPair,
  duration,
  hbars,
  intervalBar,
  intervalFigure,
  legend,
  liveSteps,
  pathText,
  spanMs,
  stackedCell,
  stepper,
  timeline,
  timelineCaption,
  vsLabel,
  type TimelineTick,
} from "./viz.js";

const TOP_FILES = 8;
const FEED_MAX = 20;
/** How to start a live run, for empty states. */
const START_HINT = html`No live runs yet. Start one with <code>node dist/night.js</code>.`;


const OUTCOME_LEGEND = legend([
  ["kept", "kept"],
  ["repaired", "kept after repair"],
  ["rejected", "rejected"],
]);

/** Kept first try, kept after a repair and rejected, as stacked segments. */
const outcomeSegments = (kept: number, keptAfterRepair: number, rejected: number): Segment[] => [
  { value: kept - keptAfterRepair, tone: "kept" },
  { value: keptAfterRepair, tone: "repaired" },
  { value: rejected, tone: "rejected" },
];

const KEPT_REJECTED = legend([
  ["kept", "kept"],
  ["rejected", "rejected"],
]);

const keptRejected = (t: { kept: number; rejected: number }): Segment[] => [
  { value: t.kept, tone: "kept" },
  { value: t.rejected, tone: "rejected" },
];

const runOutcome = (r: RunRow): SafeHtml =>
  stackedCell(outcomeSegments(r.kept, r.keptAfterRepair, r.rejected), `${r.kept} kept · ${r.rejected} rejected`);

const kindChip = (r: Pick<RunRow, "kind" | "group">): SafeHtml => html`<span class="chip">${r.group === "bench" ? "bench" : r.kind}</span>`;

/** How long a run took: to its end, else to its last event while it is going. */
const runLength = (r: RunRow): number | null => spanMs(r.startedUtc, r.endedUtc ?? r.lastEventUtc);

const runEnd = (r: RunRow, going: boolean): SafeHtml => {
  if (r.endedUtc !== null) return time(r.endedUtc);
  return html`<span class="muted">${going ? "running" : "open"}</span>`;
};

function eventFeed(events: readonly EventView[], live?: { runId: string }): SafeHtml {
  const rows = events.map(
    (e) =>
      html`<li>${clock(e.tsUtc)}<span>${e.type}${e.step === null ? "" : ` · ${e.step}`}</span>${
        e.itemId === null ? html`<span class="item"></span>` : html`<a class="item" href="${itemHref(e.itemId)}">${e.itemId}</a>`
      }</li>`,
  );
  const top = Math.max(0, ...events.map((e) => e.id));
  const liveAttrsOf = live === undefined ? html`` : html` id="events" data-feed-run="${live.runId}" data-top="${top}" data-max="${FEED_MAX}"`;
  return html`<ul class="feed stagger"${liveAttrsOf}>${rows.length === 0 ? html`<li class="empty">No events yet.</li>` : rows}</ul>`;
}

/** The night the Overview leads with: its run, its items' times and whether it is still going. */
export interface NightView {
  detail: RunDetail;
  timings: ReadonlyMap<string, ItemTiming>;
}

export interface HomeExtras {
  night: NightView | null;
  bench: readonly BenchEntry[];
  /** Per-item metrics of the kept fixes, by `metricsKey`. */
  metrics?: ReadonlyMap<string, ItemMetrics>;
  /** The search the page opened with (`?q=`). */
  query?: string;
  /** Finished live runs not opened yet; a banner when there are any. */
  unseen?: Unseen;
}

/** The banner of runs not opened yet, with a button that marks them all seen; nothing when there are none. */
export function unseenBanner(u: Unseen | undefined): SafeHtml | "" {
  if (u === undefined || u.count === 0) return "";
  const links = u.runs.map((r) => link(runHref(r.runId), `night ${dayLabel(r.night)}`));
  const list = links.flatMap((l, i) => (i === 0 ? [l] : [", ", l]));
  return html`<section class="banner" role="status"><p>${u.count} ${u.count === 1 ? "run" : "runs"} since your last visit: ${list}. ${link("/runs", "Review")}</p><button type="button" class="btn" data-seen-all>Mark all as seen</button></section>`;
}

/** A PR number as the search text matches it. */
const prText = (n: number | null): string | null => (n === null ? null : `#${n}`);

/** One tick per decided item of the night, at its decision time, toned by its final result. */
export function nightTicks(night: NightView): TimelineTick[] {
  return night.detail.items.flatMap((i) => {
    const decided = night.timings.get(i.id)?.decidedUtc;
    const ms = decided ? Date.parse(decided) : Number.NaN;
    if (i.verdict === null || Number.isNaN(ms)) return [];
    const reason = i.verdict === "KEEP" || i.reasonCode === null ? "" : ` ${i.reasonCode}`;
    return [{ ms, tone: verdictTone(i.verdict, i.attempts), href: itemHref(i.id), title: `${i.id} · ${i.ruleKey} · ${verdictWord(i.verdict, i.attempts)}${reason}` }];
  });
}

/** The plain one-line summary of a night: id, length, items tried, and whether it is still going. */
export function nightLine(r: RunRow, going: boolean): string {
  return [r.runId, duration(runLength(r)), `${r.tried} tried`, ...(going ? ["running"] : [])].join(" · ");
}

function nightKpis(d: RunDetail): SafeHtml {
  const r = d.run;
  const share = (n: number): number | null => rate(n, r.tried);
  const run = (k: string, f?: string): Live => ({ src: "run", k, f });
  const prs = d.items.filter((i) => i.prNumber !== null).length;
  const ratio = html`<span class="kept-text"${liveAttrs(run("run.kept"), r.kept)}>${r.kept}</span> / <span${liveAttrs(run("run.tried"), r.tried)}>${r.tried}</span>`;
  return html`<div class="kpis" data-run="${r.runId}">${kpi("kept / tried", ratio, { hero: true })}
${kpi("first-try kept", pct(share(r.kept - r.keptAfterRepair)), { live: run("firstTry", "pct"), raw: share(r.kept - r.keptAfterRepair) })}
${kpi("final kept", pct(share(r.kept)), { live: run("final", "pct"), raw: share(r.kept) })}
${kpi("PRs opened", prs, { live: run("prs") })}
${kpi("rejected", r.rejected, { tone: "rejected", live: run("run.rejected") })}</div>`;
}

function nightTimeline(night: NightView): SafeHtml {
  const r = night.detail.run;
  const ticks = nightTicks(night);
  const start = Date.parse(r.startedUtc);
  const ends = [r.endedUtc, r.lastEventUtc].map((t) => (t ? Date.parse(t) : Number.NaN)).filter((t) => !Number.isNaN(t));
  const end = Math.max(start, ...ends, ...ticks.map((t) => t.ms));
  const after =
    ticks.length === 0
      ? html`<p class="empty">No decisions yet in this night.</p>`
      : html`<p class="small muted">${timelineCaption(
          ticks.map((t) => t.ms),
          end,
        )}</p>`;
  const body = html`<div class="figure">${timeline(ticks, start, end)}${after}</div>`;
  return card("Night timeline", body, OUTCOME_LEGEND);
}

const VERDICT_TEXT: Readonly<Record<PairsSummary["verdict"], { text: string; chip: string; tone: Tone }>> = {
  memory_helps: { text: "measurable help", chip: "helps", tone: "kept" },
  harm_signal: { text: "a sign of harm", chip: "harm signal", tone: "rejected" },
  inconclusive: { text: "no measurable help, inconclusive", chip: "inconclusive", tone: "muted" },
  not_testable: { text: "too few pairs to test", chip: "not testable", tone: "muted" },
};

const verdictChip = (p: PairsSummary): SafeHtml => badge(VERDICT_TEXT[p.verdict].tone, VERDICT_TEXT[p.verdict].chip);

/** The newest entry with a summary of the wanted kind. */
const newest = <T>(entries: readonly BenchEntry[], pick: (e: BenchEntry) => T | null): { entry: BenchEntry; value: T } | null => {
  for (const entry of [...entries].reverse()) {
    const value = pick(entry);
    if (value !== null) return { entry, value };
  }
  return null;
};

const repairOf = (e: BenchEntry) => (e.repair !== null && e.repair.overall.n > 0 ? e.repair : null);
const pairsOf = (e: BenchEntry) => e.pairs;

const repairSentence = (rate: number | null): string => `Repair fixes ${pct(rate)} of failed first attempts`;
const memorySentence = (p: PairsSummary): string => `Lessons memory: ${VERDICT_TEXT[p.verdict].text}`;
const share = (v: number): string => pct(v);
const interval = (low: number | undefined, high: number | undefined, scale: (v: number) => string): string =>
  low === undefined || high === undefined ? "n/a" : `${scale(low)} to ${scale(high)}`;

function rateInterval(line: { rate: number | null; interval: { low: number; high: number } | null }): SafeHtml {
  return intervalBar({
    point: line.rate,
    low: line.interval?.low ?? null,
    high: line.interval?.high ?? null,
    label: rateLabel(line),
  });
}

type RateLine = Parameters<typeof rateInterval>[0];

function rateLabel(line: RateLine): string {
  return `${pct(line.rate)}, 95% interval ${interval(line.interval?.low, line.interval?.high, share)}`;
}

/** A headline rate as a full-width figure with its axis, point and interval labelled. */
function rateFigure(line: RateLine): SafeHtml {
  return intervalFigure({ point: line.rate, low: line.interval?.low ?? null, high: line.interval?.high ?? null, label: rateLabel(line) });
}

function experiments(bench: readonly BenchEntry[]): SafeHtml {
  const repair = newest(bench, repairOf);
  const pairs = newest(bench, pairsOf);
  if (repair === null && pairs === null) return panel("Experiments", html`<p class="empty">No benchmarks recorded.</p>`);
  const o = repair?.value.overall;
  const repairPart =
    o === undefined
      ? html`<p class="empty">No repair replays recorded.</p>`
      : html`<div class="figure"><p class="headline">${repairSentence(o.rate)}</p>${rateFigure(o)}<p class="small muted">${o.repaired} of ${o.n} · 95% interval ${interval(o.interval?.low, o.interval?.high, share)}</p></div>`;
  const memoryPart = pairs === null ? "" : html`<p class="summary">${memorySentence(pairs.value)} ${verdictChip(pairs.value)}</p>`;
  return panel("Experiments", html`<div class="stack">${repairPart}${memoryPart}</div>`, link("/bench", "Benchmarks"));
}

type KeptFixRow = Overview["keptFixes"][number];

const keptColumns = (rows: readonly KeptFixRow[], metrics: ReadonlyMap<string, ItemMetrics> | undefined): Column<KeptFixRow>[] => [
  col("item", (f) => idLink(itemHref(f.itemId), f.itemId), (f) => f.itemId),
  col("run", (f) => idLink(runHref(f.runId), f.runId), (f) => f.runId),
  col("rule", (f) => html`<code>${f.ruleKey}</code>`, (f) => f.ruleKey),
  col("file", (f) => pathText(f.file), (f) => f.file),
  num("attempts", (f) => f.attempts, (f) => f.attempts),
  num("PR", (f) => prLink(f.prNumber, f.prUrl), (f) => f.prNumber),
  ...metricColumns(rows, (f) => metrics?.get(metricsKey(f.runId, f.itemId))),
];

const keptText = (f: KeptFixRow): string => searchText(f.itemId, f.ruleKey, f.file, prText(f.prNumber));

function scopeLine(o: Overview): SafeHtml {
  const ov = (k: string): Live => ({ src: "overview", k });
  const t = o.tally;
  const runs = o.scope === "live" ? html`${liveSpan(o.runs.live, ov("runs.live"))} live nights` : html`${liveSpan(o.runs.live, ov("runs.live"))} live and ${liveSpan(o.runs.bench, ov("runs.bench"))} bench runs`;
  return html`<p class="summary">Across ${runs}: <strong>${liveSpan(t.tried, ov("tally.tried"))}</strong> tried · <strong>${liveSpan(t.kept, ov("tally.kept"))}</strong> kept · <strong>${liveSpan(t.rejected, ov("tally.rejected"))}</strong> rejected · <strong>${liveSpan(t.neededRepair, ov("tally.neededRepair"))}</strong> needed a repair</p>`;
}

export function homePage(o: Overview, now: NowPanel, touch: TouchPoints, extras: HomeExtras = { night: null, bench: [] }): PageParts {
  const night = extras.night;
  const going = night !== null && now.run?.runId === night.detail.run.runId;
  const lead =
    night === null
      ? html`<section class="card"><p class="empty">${START_HINT}</p></section>`
      : html`${nightKpis(night.detail)}${nightTimeline(night)}`;
  const reasons = hbars(
    o.rejectionReasons.map((r) => ({ label: html`<code>${r.code}</code>`, title: r.sentence, segments: [{ value: r.count, tone: "rejected" }], note: String(r.count) })),
    "No rejections.",
  );
  const files = hbars(
    touch.files.slice(0, TOP_FILES).map((f) => ({ label: pathText(f.key), segments: keptRejected(f), note: `${f.kept} / ${f.tried}` })),
    "Nothing touched yet.",
  );
  const summary = night === null ? "" : html`<p class="summary">${link(runHref(night.detail.run.runId), nightLine(night.detail.run, going))}</p>`;
  const kept = listPanel({
    id: "kept",
    title: "Fixes kept",
    columns: keptColumns(o.keptFixes, extras.metrics),
    sections: [{ rows: o.keptFixes }],
    text: keptText,
    query: extras.query ?? "",
    empty: "No fixes kept yet.",
    searchLabel: "Search kept fixes by item, rule, file or PR",
    cls: "card kept-list",
  });
  const body = flow(
    "overview",
    html`${pageHead(html`<h1>Overview</h1>`, html`${summary}${scopeLine(o)}`, segmented("/", o.scope))}
${unseenBanner(extras.unseen)}
${lead}
<div class="row3 min220">${panel("Why fixes were rejected", reasons)}${panel("Most touched files", files, KEPT_REJECTED)}${experiments(extras.bench)}</div>
${kept}`,
  );
  return { title: "Overview", active: "overview", body };
}

const newChip = html`<span class="chip new">new</span>`;

const runColumns = (unseen: ReadonlySet<string>): Column<RunRow>[] => [
  col("run", (r) => html`${idLink(runHref(r.runId), r.runId)}${unseen.has(r.runId) ? newChip : ""}`, (r) => r.runId),
  col("kind", kindChip, (r) => r.kind),
  col("started (UTC)", (r) => time(r.startedUtc), (r) => r.startedUtc),
  num("duration", (r) => (r.endedUtc === null ? html`<span class="muted">open</span>` : duration(runLength(r))), (r) => (r.endedUtc === null ? null : runLength(r))),
  col("outcome", runOutcome, (r) => r.kept),
  num("tried", (r) => r.tried, (r) => r.tried),
  num("needed repair", (r) => r.repaired, (r) => r.repaired),
  num("kept after repair", (r) => r.keptAfterRepair, (r) => r.keptAfterRepair),
  num("kept rate", (r) => pct(rate(r.kept, r.tried)), (r) => rate(r.kept, r.tried)),
];

const RUN_GROUPS: readonly [RunRow["group"], string][] = [
  ["live", "Live nights"],
  ["bench", "Bench runs"],
  ["other", "Other runs"],
];

export function runsPage(runs: readonly RunRow[], query = "", unseen: ReadonlySet<string> = new Set()): PageParts {
  const sections = RUN_GROUPS.map(([group, label]) => ({ label, rows: runs.filter((r) => r.group === group) }));
  const list = listPanel({
    id: "runs",
    title: "All runs",
    columns: runColumns(unseen),
    sections,
    text: (r) => searchText(r.runId, r.kind, r.group),
    query,
    empty: "No runs yet.",
    searchLabel: "Search runs by id or kind",
    aside: OUTCOME_LEGEND,
    cls: "card grow",
  });
  const body = fit("runs", html`${pageHead(html`<h1>Runs</h1>`, `${runs.length} runs, newest first`)}
${list}`);
  return { title: "Runs", active: "runs", body };
}

/** What the Live page shows beside the run: the crew's current work, item times, recent events. */
export interface RunExtras {
  now: NowPanel | null;
  /** Start and decision times; time to fix falls back to them for items without metrics. */
  timings: ReadonlyMap<string, ItemTiming>;
  events: readonly EventView[];
  latestItemId: string | null;
  /** Per-item metrics of the run's items, by `metricsKey`. */
  metrics?: ReadonlyMap<string, ItemMetrics>;
  /** The search the page opened with (`?q=`). */
  query?: string;
}

function nowCard(now: NowPanel): SafeHtml {
  const cur = now.current;
  const n = (k: string): Live => ({ src: "now", k });
  const what = html`<div class="what"><a id="now-item" href="${cur === null ? "#now" : itemHref(cur.itemId)}">${liveSpan(cur?.itemId, n("current.itemId"), "mono")}</a>${liveSpan(cur?.ruleKey, n("current.ruleKey"), "mono")}${liveSpan(cur?.file, n("current.file"), "mono trunc")}<span class="small muted">attempt ${liveSpan(cur?.attempt, n("current.attempt"))}</span></div>`;
  return html`<section class="card now" id="now" aria-live="polite"><div class="card-head"><h2>Now</h2></div>${what}${stepper(liveSteps(cur?.step ?? null), "now-steps")}</section>`;
}

type RunItem = RunDetail["items"][number];

/** The run's items as a searchable list with their time to fix, tokens, cost and lines changed. */
function itemsPanel(detail: RunDetail, extras: RunExtras): SafeHtml {
  const d = { ...detail, items: detail.items.filter(isTried) };
  const runStart = Date.parse(d.run.startedUtc);
  const took = (i: RunItem): number | null => {
    const t = extras.timings.get(i.id);
    const start = t?.startedUtc ? Math.max(Date.parse(t.startedUtc), runStart) : Number.NaN;
    const end = t?.decidedUtc ? Date.parse(t.decidedUtc) : Number.NaN;
    return Number.isNaN(start) || Number.isNaN(end) || end < start ? null : end - start;
  };
  const metricsOf = (i: RunItem): ItemMetrics =>
    extras.metrics?.get(metricsKey(d.run.runId, i.id)) ?? { timeToFixMs: took(i), usage: EMPTY_USAGE, tokens: 0, linesChanged: i.linesChanged };
  const reason = (i: RunItem): string | null => (i.verdict === "KEEP" ? null : i.reasonCode);
  return listPanel<RunItem>({
    id: "items",
    title: "Items",
    columns: [
      col("final", (i) => verdictBadge(i.verdict, i.attempts), (i) => verdictWord(i.verdict, i.attempts)),
      col("item", (i) => html`${idLink(itemHref(i.id), i.id)}${retryNote(i.retryOf)}`, (i) => i.id),
      col("rule", (i) => html`<code>${i.ruleKey}</code>`, (i) => i.ruleKey),
      col("file", (i) => pathText(i.file), (i) => i.file),
      num("attempts", (i) => i.attempts, (i) => i.attempts),
      col("reason", (i) => reasonCell(reason(i)), reason),
      num("PR", (i) => prLink(i.prNumber, i.prUrl), (i) => i.prNumber),
      ...metricColumns(d.items, metricsOf),
    ],
    sections: [{ rows: d.items }],
    text: (i) => searchText(i.id, i.ruleKey, i.file, reason(i), prText(i.prNumber)),
    query: extras.query ?? "",
    empty: "No items in this run.",
    searchLabel: "Search items by id, rule, file, reason or PR",
    aside: OUTCOME_LEGEND,
  });
}

const CLOSED_OUT_COLUMNS: Column<ClosedOutItem>[] = [
  col("item", (i) => idLink(itemHref(i.id), i.id), (i) => i.id),
  col("rule", (i) => html`<code>${i.ruleKey}</code>`, (i) => i.ruleKey),
  col("file", (i) => pathText(i.file), (i) => i.file),
];

/** Items listed apart from the worked ones, collapsed by default; empty when there are none. */
function collapsedItems(id: string, title: string, items: readonly ClosedOutItem[]): SafeHtml | "" {
  if (items.length === 0) return "";
  return html`<details class="card closed-out" id="${id}"><summary>${title} (${items.length})</summary>${table(CLOSED_OUT_COLUMNS, items, "None.")}</details>`;
}

export function runPage(d: RunDetail, extras: RunExtras = { now: null, timings: new Map(), events: [], latestItemId: null }): PageParts {
  const r = d.run;
  const going = extras.now?.run?.runId === r.runId;
  const run = (k: string): Live => ({ src: "run", k });
  const counts = html`<span class="stacked"${going ? attr("data-run", r.runId) : ""}><span class="cellbar">${barSvg(outcomeSegments(r.kept, r.keptAfterRepair, r.rejected), r.kept + r.rejected)}</span><span class="n"><span class="kept-text"${liveAttrs(run("run.kept"), r.kept)}>${r.kept}</span> kept · <span${liveAttrs(run("run.rejected"), r.rejected)}>${r.rejected}</span> rejected · <span${liveAttrs(run("run.repaired"), r.repaired)}>${r.repaired}</span> needed a repair · ${r.keptAfterRepair} kept after repair</span></span>`;
  const meta = html`${kindChip(r)}<span>${time(r.startedUtc)} → ${runEnd(r, going)}</span><span>${duration(runLength(r))}</span>${counts}`;
  const latest = extras.latestItemId === null ? "" : html`<a class="btn" href="${itemHref(extras.latestItemId)}">Latest item</a>`;
  const body = fit(
    "run",
    html`${pageHead(html`<h1 class="mono">${r.runId}</h1>`, meta, html`${latest}${askButton(`What happened in run ${r.runId}?`)}`)}
${going && extras.now !== null ? nowCard(extras.now) : ""}
<div class="duo grow">${itemsPanel(d, extras)}${panel("Recent events", eventFeed(extras.events, { runId: r.runId }))}</div>
${collapsedItems("scouted", "Scouted, not tried", d.scouted)}
${collapsedItems("closed-out", "Closed out in this run", d.closedOut)}`,
  );
  return { title: `Run ${r.runId}`, active: "run", runId: r.runId, crumbs: [{ label: "Runs", href: "/runs" }, { label: r.runId }], body };
}

const STEP_COLUMNS: Column<StepView>[] = [
  col("step", (s) => s.step),
  col("status", (s) => s.status),
  col("started (UTC)", (s) => time(s.startedUtc)),
  num("seconds", (s) => fixed(s.seconds, 1)),
  col("result", (s) => s.summary),
];

const runCell = (runId: string | null): SafeHtml => (runId === null ? DASH : link(runHref(runId), runId));

/** Each line of a diff, added lines tinted ok and removed lines tinted fail. */
export function diffBlock(diff: string): SafeHtml {
  const lines = diff.replace(/\n$/, "").split("\n");
  const cls = (l: string): string => {
    if (l.startsWith("@@")) return "hunk";
    if (l.startsWith("+") && !l.startsWith("+++")) return "add";
    return l.startsWith("-") && !l.startsWith("---") ? "del" : "";
  };
  return html`<pre class="diff">${lines.map((l) => html`<span class="${cls(l)}">${l}</span>`)}</pre>`;
}

function evidence(a: AttemptView): SafeHtml {
  const failed = a.verdict !== null && a.verdict !== "KEEP";
  const tails = a.steps.flatMap((s) => s.outputs.map((o) => html`<p class="small muted">${s.step} · ${o.name} output</p><pre>${o.tail}</pre>`));
  return html`<details${failed && tails.length > 0 ? attr("open", "") : ""}><summary>${failed ? "Failure evidence" : "Step details"}</summary>${table(STEP_COLUMNS, a.steps, "No steps recorded.")}${tails}</details>`;
}

function lessons(a: AttemptView): SafeHtml {
  if (a.lessons.length === 0) return html`<p class="small muted">No lessons shown.</p>`;
  return html`<div><p class="small muted">Lessons shown (${a.lessons.length})</p><ul class="lessons">${a.lessons.map(
    (l) => html`<li><blockquote>${l.text}<cite>${l.id} · ${l.status}</cite></blockquote></li>`,
  )}</ul></div>`;
}

function attemptBlock(a: AttemptView): SafeHtml {
  const tries = a.verdict === null ? 1 : a.attempt;
  return html`<li class="attempt"><svg class="marker" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><circle class="${verdictTone(a.verdict, tries)}" cx="6" cy="6" r="5.5"/></svg>
<div class="attempt-head"><h3>Attempt ${a.attempt} · ${a.attempt > 1 ? "repair" : "first try"}</h3>${verdictBadge(a.verdict, tries)}</div>
<div class="attempt-body">${stepper(attemptSteps(a.steps))}
<dl class="facts"><dt>Worked in run</dt><dd>${runCell(a.runId)}</dd><dt>Reason</dt><dd>${reasonCell(a.reasonCode)}</dd><dt>PR</dt><dd>${prLink(a.prNumber, a.prUrl)}</dd>
<dt>Lines changed</dt><dd>${a.linesChanged ?? "–"}</dd></dl>
${evidence(a)}
${a.diff === null ? html`<p class="small muted">No diff stored.</p>` : diffBlock(a.diff)}
${lessons(a)}</div></li>`;
}

/** The final verdict of an item, with the reason when it was not kept. */
const finalCell = (f: FinalResult): SafeHtml[] => [
  verdictBadge(f.verdict, f.attempts),
  f.verdict === null || f.verdict === "KEEP" ? html`` : html` ${reasonCell(f.reasonCode)}`,
];

const copyChip = (c: ItemDetail["copies"][number]): SafeHtml =>
  html`<span class="chip ${verdictTone(c.verdict, c.attempts)}" title="${[c.label, c.arm].filter((x) => x !== null).join(" ")}">${toneEdge(verdictTone(c.verdict, c.attempts))}${link(itemHref(c.id), c.id)} · ${verdictWord(c.verdict, c.attempts)}${
    c.verdict === null || c.verdict === "KEEP" ? "" : html` ${reasonCell(c.reasonCode)}`
  }</span>`;

export function itemPage(d: ItemDetail): PageParts {
  const i = d.item;
  const o = d.original;
  const last = d.attempts.findLast((a) => a.verdict !== null);
  const worked = [...new Set(d.attempts.flatMap((a) => (a.runId === null ? [] : [a.runId])))];
  const meta = html`${verdictBadge(last?.verdict ?? null, last?.attempt ?? d.attempts.length)}<code>${i.ruleKey}</code>${pathText(i.file)}`;
  const facts = html`<dl class="facts">
<dt>Rule</dt><dd><code>${i.ruleKey}</code></dd><dt>File</dt><dd>${i.file}</dd>
<dt>Issue keys</dt><dd>${i.issueKeys.length === 0 ? "–" : i.issueKeys.join(", ")}</dd>
<dt>Status</dt><dd>${i.status}</dd><dt>Severity</dt><dd>${i.severity ?? "–"}</dd>
<dt>Scouted in</dt><dd>${runCell(i.scoutedIn)}</dd>
${d.retried === null ? "" : html`<dt>Retry of</dt><dd>${link(itemHref(d.retried.id), d.retried.id)}</dd><dt>Original's final</dt><dd>${finalCell(d.retried)}</dd>`}
<dt>Worked on in</dt><dd>${worked.length === 0 ? "–" : html`<span class="chips">${worked.map((r) => html`<span class="chip">${link(runHref(r), r)}</span>`)}</span>`}</dd>
${o === null ? "" : html`<dt>Copy of</dt><dd>${link(itemHref(o.id), o.id)} <span class="muted">${i.benchLabel ?? ""} ${i.benchArm ?? ""}</span></dd><dt>Original's final</dt><dd>${finalCell(o)}</dd>`}
</dl>`;
  const copies = d.copies.length === 0 ? "" : html`<h3>Bench and repair copies (${d.copies.length})</h3><div class="chips">${d.copies.map(copyChip)}</div>`;
  const retries = d.retries.length === 0 ? "" : html`<h3>Retries (${d.retries.length})</h3><div class="chips">${d.retries.map((r) => copyChip({ ...r, label: null, arm: null }))}</div>`;
  const attempts = d.attempts.length === 0 ? html`<p class="empty">Not tried yet.</p>` : html`<ol class="attempts">${d.attempts.map(attemptBlock)}</ol>`;
  const closeout = d.closeout === null ? "" : html`<p class="small muted">Closeout: ${d.closeout.summary} · ${time(d.closeout.finishedUtc)}</p>`;
  const body = fit(
    "item",
    html`${pageHead(html`<h1 class="mono">${i.id}</h1>`, meta, askButton(`What happened on item ${i.id}?`))}
<div class="duo grow">${panel(`Attempts (${d.attempts.length})`, html`${attempts}${closeout}`)}
<div class="col"><section class="card">${scrollBox("Item facts", html`${facts}${copies}${retries}`)}</section>
${panel(`Events (${d.events.length})`, eventFeed(d.events), "", "card grow")}</div></div>`,
  );
  return { title: `Item ${i.id}`, active: "item", crumbs: itemCrumbs(d), body };
}

/** Runs, the run that last worked on the item (else the run that found it), the item. */
export function itemCrumbs(d: Pick<ItemDetail, "item" | "attempts">): Crumb[] {
  const runs = [...d.attempts.map((a) => a.runId).reverse(), d.item.runId, d.item.scoutedIn];
  const runId = runs.find((r): r is string => typeof r === "string" && r !== "") ?? d.item.scoutedIn;
  return [{ label: "Runs", href: "/runs" }, { label: runId, href: runHref(runId) }, { label: d.item.id }];
}

const points = (v: number): string => `${v.toFixed(1)} pts`;

const REASON_COLUMNS: Column<NonNullable<BenchEntry["repair"]>["byReason"][number]>[] = [
  col("source reason", (x) => reasonCell(x.reason)),
  num("replayed", (x) => x.line.n),
  num("repaired", (x) => x.line.repaired),
  num("rate", (x) => pct(x.line.rate)),
  col("95% interval", (x) => html`<span class="stacked"><span class="cellbar">${rateInterval(x.line)}</span><span class="n">${interval(x.line.interval?.low, x.line.interval?.high, share)}</span></span>`),
];

const REPLAY_COLUMNS: Column<BenchEntry>[] = [
  col("label", (e) => idLink(runHref(e.runId), e.label)),
  num("replayed", (e) => e.repair?.overall.n),
  num("repaired", (e) => e.repair?.overall.repaired),
  num("rate", (e) => pct(e.repair?.overall.rate)),
  col("excluded", (e) => (e.repair?.excluded ?? []).filter((x) => x.count > 0).map((x) => `${x.why} ${x.count}`).join(", ") || "–"),
];

function repairCard(entries: readonly BenchEntry[]): SafeHtml {
  const repairs = entries.filter((e) => e.repair !== null);
  const latest = newest(entries, repairOf);
  if (latest === null) return card("Repair loop", html`<p class="empty">No repair replays recorded.</p>`, "", WIDE);
  const o = latest.value.overall;
  const figure = html`<div class="figure"><p class="headline">${repairSentence(o.rate)}</p>${rateFigure(o)}
<p class="small muted">${o.n} replayed · ${o.repaired} repaired · 95% interval ${interval(o.interval?.low, o.interval?.high, share)} · ${latest.entry.label}</p></div>`;
  const body = html`<div class="stack">${split(figure, table(REASON_COLUMNS, latest.value.byReason, "No replays."))}
${repairs.length > 1 ? html`<div><h3>All replays</h3>${table(REPLAY_COLUMNS, repairs)}</div>` : ""}</div>`;
  return panel("Repair loop", body, "", WIDE);
}

const PAIRS_COLUMNS: Column<BenchEntry & { pairs: PairsSummary }>[] = [
  col("label", (e) => idLink(runHref(e.runId), e.label)),
  num("n", (e) => e.pairs.n),
  num("effect", (e) => (e.pairs.effect === null ? "n/a" : points(e.pairs.effect))),
  col("95% interval", (e) => {
    const iv = e.pairs.interval;
    const text = interval(iv?.low, iv?.high, points);
    return html`<span class="stacked"><span class="cellbar">${intervalBar({ point: e.pairs.effect, low: iv?.low ?? null, high: iv?.high ?? null, min: -100, max: 100, label: `effect ${text}` })}</span><span class="n">${text}</span></span>`;
  }),
  num("b / c", (e) => `${e.pairs.b} / ${e.pairs.c}`),
  col("verdict", (e) => verdictChip(e.pairs)),
];

function memoryCard(entries: readonly BenchEntry[]): SafeHtml {
  const runs = entries.filter((e): e is BenchEntry & { pairs: PairsSummary } => e.pairs !== null);
  const latest = runs.at(-1);
  if (latest === undefined) return card("Lessons memory", html`<p class="empty">No with/without runs recorded.</p>`, "", WIDE);
  const p = latest.pairs;
  const line = `${memorySentence(p)}. Kept ${pct(p.keptRateWith)} with lessons and ${pct(p.keptRateWithout)} without, over ${p.n} pairs (${latest.label}).`;
  const dots = html`<ul class="dotplot">${runs.map(
    (e) =>
      html`<li><span class="l mono" title="${e.label}">${e.label}</span>${dotPair(e.pairs.keptRateWith, e.pairs.keptRateWithout, `${e.label}: kept ${pct(e.pairs.keptRateWith)} with, ${pct(e.pairs.keptRateWithout)} without`)}<span class="n">${vsLabel(e.pairs.keptRateWith, e.pairs.keptRateWithout)}</span></li>`,
  )}</ul>`;
  const figure = html`<div class="figure dots-fig"><p class="summary">${line}</p>${legend([["repaired", "kept with lessons"], ["muted", "kept without"]])}${dots}</div>`;
  return panel("Lessons memory", split(figure, table(PAIRS_COLUMNS, runs)), "", WIDE);
}

function benchLine(entries: readonly BenchEntry[]): string {
  const repair = newest(entries, repairOf);
  const pairs = newest(entries, pairsOf);
  const parts = [
    ...(repair === null ? [] : [`${repairSentence(repair.value.overall.rate)} (${repair.value.overall.repaired} of ${repair.value.overall.n}).`]),
    ...(pairs === null ? [] : [`${memorySentence(pairs.value)}.`]),
  ];
  return parts.length === 0 ? "No benchmarks recorded." : parts.join(" ");
}

const LABEL_COLUMNS: Column<BenchEntry>[] = [
  col("label", (e) => idLink(runHref(e.runId), e.label)),
  col("kind", (e) => (e.kind === "pairs" ? "with / without" : "repair replay")),
  col("started (UTC)", (e) => time(e.startedUtc)),
];

export function benchPage(entries: readonly BenchEntry[]): PageParts {
  const errors = entries.filter((e) => e.error !== null);
  const unreadable = errors.length === 0 ? "" : html`<h3>Unreadable labels</h3><ul>${errors.map((e) => html`<li><span class="mono">${e.label}</span>: ${e.error}</li>`)}</ul>`;
  const body = fit(
    "bench",
    html`${pageHead(html`<h1>Benchmarks</h1>`, benchLine(entries))}
${repairCard(entries)}
${memoryCard(entries)}
${panel(`Labels (${entries.length})`, html`${table(LABEL_COLUMNS, entries, "No benchmarks recorded.")}${unreadable}`)}`,
  );
  return { title: "Benchmarks", active: "bench", body };
}

const touchColumns = (head: string, key: (k: string) => unknown): Column<TouchRow>[] => [
  col(head, (t) => key(t.key), (t) => t.key),
  num("tried", (t) => t.tried, (t) => t.tried),
  col("kept / rejected", (t) => stackedCell(keptRejected(t), `${t.kept} / ${t.rejected}`), (t) => t.kept),
  num("kept rate", (t) => pct(t.keptRate), (t) => t.keptRate),
  num("lines changed", (t) => t.linesChanged, (t) => t.linesChanged),
];

export function touchPage(t: TouchPoints, query = ""): PageParts {
  const scope = t.scope === "live" ? "live runs" : "live and bench runs";
  const dirs = hbars(
    t.directories.map((f) => ({ label: pathText(f.key), title: f.key, segments: keptRejected(f), note: `${f.kept} / ${f.tried}` })),
    "Nothing touched yet.",
  );
  const files = listPanel({
    id: "files",
    title: "Files",
    columns: touchColumns("file", (k) => pathText(k)),
    sections: [{ rows: t.files }],
    text: (f) => searchText(f.key),
    query,
    empty: "Nothing touched yet.",
    searchLabel: "Search files by path",
    cls: "card grow2",
  });
  const body = fit(
    "touch",
    html`${pageHead(html`<h1>Touch points</h1>`, `Sonar rules, directories and files the crew worked on in ${scope}.`, segmented("/touch", t.scope))}
<div class="row2 grow">${panel("Sonar rules", table(touchColumns("rule", (k) => html`<code>${k}</code>`), t.rules, "Nothing touched yet."), KEPT_REJECTED)}
${panel("Directories", dirs, KEPT_REJECTED)}</div>
${files}`,
  );
  return { title: "Touch points", active: "touch", body };
}

export function notFoundPage(what: string): PageParts {
  const body = html`<section class="card notfound"><h1>Not found</h1><p class="muted">${what}</p><p><a class="btn" href="/">${icon("back")}Back to the overview</a></p></section>`;
  return { title: "Not found", active: "none", body };
}
