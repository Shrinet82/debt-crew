import { LIST_SCRIPT, SHELL_SCRIPT } from "./client.js";
import type { NavTargets } from "./data.js";
import { iconSvg, LOGO_SVG, type IconName } from "./icons.js";
import type { RangeInfo } from "./range.js";
import { BODY_FONT_PX, STYLE } from "./styles.js";

export { BODY_FONT_PX };

/** HTML that is already escaped. Everything else put into `html` is escaped. */
export class SafeHtml {
  constructor(readonly value: string) {}
  toString(): string {
    return this.value;
  }
}

const ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

function piece(v: unknown): string {
  if (v instanceof SafeHtml) return v.value;
  if (Array.isArray(v)) return v.map(piece).join("");
  if (v === null || v === undefined || v === false) return "";
  return esc(String(v));
}

/** Template tag that escapes every interpolated value unless it is SafeHtml; arrays are joined. */
export function html(strings: TemplateStringsArray, ...values: unknown[]): SafeHtml {
  let out = strings[0] ?? "";
  values.forEach((v, i) => {
    out += piece(v) + (strings[i + 1] ?? "");
  });
  return new SafeHtml(out);
}

/** An attribute when `on`, else nothing; the value is escaped. */
export const attr = (name: string, value: string | number | null | undefined): SafeHtml =>
  value === null || value === undefined ? html`` : new SafeHtml(` ${name}="${esc(String(value))}"`);

export const pct = (v: number | null | undefined, digits = 1): string =>
  v === null || v === undefined ? "n/a" : `${(v * 100).toFixed(digits)}%`;

export const fixed = (v: number | null | undefined, digits = 2): string =>
  v === null || v === undefined ? "n/a" : v.toFixed(digits);

/** An ISO time as `YYYY-MM-DD HH:MM:SS`. */
export const shortTime = (iso: string): string => iso.replace("T", " ").replace(/\.\d+Z?$|Z$/, "");

const DASH = html`<span class="muted">–</span>`;

/** An ISO time as `YYYY-MM-DD HH:MM:SS` UTC, with the full value as a tooltip. */
export function time(iso: string | null | undefined): SafeHtml {
  if (!iso) return DASH;
  return html`<time datetime="${iso}" title="${iso}">${shortTime(iso)}</time>`;
}

/** An ISO time as the time of day `HH:MM:SS`, with the full value as a tooltip. */
export function clock(iso: string): SafeHtml {
  return html`<time datetime="${iso}" title="${iso}">${shortTime(iso).slice(11)}</time>`;
}

export const link = (href: string, text: unknown): SafeHtml => html`<a href="${href}">${text}</a>`;

/** A link to a run or an item, its id set in mono. */
export const idLink = (href: string, id: string): SafeHtml => html`<a class="mono" href="${href}">${id}</a>`;

export const itemHref = (id: string): string => `/items/${encodeURIComponent(id)}`;
/** "retry of <item>" with a link to the original; nothing for an item that is not a retry. */
export const retryNote = (retryOf: string | null): SafeHtml =>
  retryOf === null ? html`` : html` <span class="small muted">retry of ${link(itemHref(retryOf), retryOf)}</span>`;

export const runHref = (id: string): string => `/runs/${encodeURIComponent(id)}`;
export const askHref = (question: string): string => `/ask?q=${encodeURIComponent(question)}`;

export function prLink(prNumber: number | null, url: string | null): SafeHtml {
  if (prNumber === null) return DASH;
  return url === null ? html`#${prNumber}` : html`<a href="${url}" rel="noreferrer">#${prNumber}</a>`;
}

export const icon = (name: IconName): SafeHtml => new SafeHtml(iconSvg(name));

/** Verdict tones, and the same three amber encodings by look (solid, pale with an edge, striped) for other data. */
export type VerdictTone = "kept" | "rejected" | "repaired" | "muted";
export type Tone = VerdictTone | "solid" | "pale" | "striped";

/** The id of the amber stripe pattern each page defines once, for "kept after repair". */
export const STRIPES_ID = "stripes";

/** Hidden SVG defs: the stripe pattern (amber on pale amber) the charts and chips fill with. */
export const SVG_DEFS = new SafeHtml(
  `<svg class="defs" aria-hidden="true" focusable="false" width="0" height="0"><defs><pattern id="${STRIPES_ID}" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="4" height="4" fill="#f1d9c2"/><rect width="2" height="4" fill="#a55d12"/></pattern></defs></svg>`,
);

/** A striped edge for a "kept after repair" chip; nothing for other tones. */
export const toneEdge = (tone: Tone): SafeHtml =>
  tone === "repaired" ? html`<svg class="edge" viewBox="0 0 6 18" preserveAspectRatio="none" aria-hidden="true" focusable="false"><rect class="repaired" width="6" height="18"/></svg>` : html``;

export const badge = (tone: Tone, text: string): SafeHtml => html`<span class="badge ${tone}">${toneEdge(tone)}${text}</span>`;

/** The tone of a final result: kept, kept after a repair, rejected, or not decided. */
export function verdictTone(verdict: string | null, attempts: number): VerdictTone {
  if (verdict === null) return "muted";
  if (verdict !== "KEEP") return "rejected";
  return attempts > 1 ? "repaired" : "kept";
}

const VERDICT_WORDS: Readonly<Record<VerdictTone, string>> = { kept: "kept", repaired: "kept after repair", rejected: "rejected", muted: "pending" };

/** The words for a final result, as the verdict chip shows them. */
export function verdictWord(verdict: string | null, attempts: number): string {
  if (verdict === null && attempts === 0) return "not tried";
  return VERDICT_WORDS[verdictTone(verdict, attempts)];
}

/** The final result of an item: kept, kept after a repair, rejected, or not tried yet. */
export const verdictBadge = (verdict: string | null, attempts: number): SafeHtml =>
  badge(verdictTone(verdict, attempts), verdictWord(verdict, attempts));

export interface Column<T> {
  head: string;
  cell: (row: T) => unknown;
  num?: boolean;
  /** The value a click on the header sorts by; the column cannot be sorted without it. Null sorts last. */
  sort?: (row: T) => number | string | null;
  /** A tooltip on the header. */
  title?: string;
}

export interface TableOptions<T> {
  id?: string;
  /** The text the search box matches in a row (see `searchText`); rows carry it as `data-text`. */
  text?: (row: T) => string;
  /** The search the page opened with: rows that do not match are hidden. */
  query?: string;
}

const normQuery = (q: string | undefined): string => (q ?? "").trim().toLowerCase();

/** True when the row text holds the query (case-insensitive); an empty query matches every row. */
export const matchesQuery = (text: string, query: string | undefined): boolean => text.includes(normQuery(query));

/** The text a row is searched by: its parts, lowercased and joined. */
export const searchText = (...parts: readonly (string | number | null | undefined)[]): string =>
  parts
    .filter((p) => p !== null && p !== undefined && p !== "")
    .join(" ")
    .toLowerCase();

const sortValue = (v: number | string | null): string => (v === null ? "" : typeof v === "number" ? String(v) : v.toLowerCase());

function headCell<T>(c: Column<T>): SafeHtml {
  const cls = html`${attr("class", c.num === true ? "num" : null)}${attr("title", c.title)}`;
  return html`<th${cls}>${c.head}</th>`;
}

const bodyCell = <T>(c: Column<T>, row: T): SafeHtml =>
  html`<td class="${numClass(c)}"${c.sort === undefined ? "" : attr("data-v", sortValue(c.sort(row)))}>${c.cell(row)}</td>`;

/** The search box of a list: filters the table with id `tableId` as you type and says how many rows show. */
export function searchBox(tableId: string, label: string, counts: { shown: number; total: number }, query: string, main = true): SafeHtml {
  return html`<div class="search" role="search"><input type="search" id="${tableId}-q" data-search-for="${tableId}"${main ? html` data-main` : ""} value="${query}" placeholder="Search" aria-label="${label}" autocomplete="off" spellcheck="false"><span class="count" data-count-for="${tableId}" aria-live="polite">${counts.shown} of ${counts.total}</span></div>`;
}

export interface Section<T> {
  /** A quiet label row above the section's rows. */
  label?: string;
  rows: readonly T[];
}

const numClass = <T>(c: Column<T>): string | false => (c.num === true ? "num" : false);

const hiddenIf = (hide: boolean): SafeHtml | string => (hide ? html` hidden` : "");

/**
 * A table split into labelled sections, each its own body; one empty row when every section is empty.
 * With `text`, rows carry their search text, rows not matching `query` are hidden, and a no-match row follows.
 */
export function sectionedTable<T>(columns: readonly Column<T>[], sections: readonly Section<T>[], empty = "Nothing yet.", opts: TableOptions<T> = {}): SafeHtml {
  const filled = sections.filter((s) => s.rows.length > 0);
  const text = opts.text;
  const shows = (r: T): boolean => text === undefined || matchesQuery(text(r), opts.query);
  const row = (r: T): SafeHtml => html`<tr${text === undefined ? "" : attr("data-text", text(r))}${hiddenIf(!shows(r))}>${columns.map((c) => bodyCell(c, r))}</tr>`;
  const label = (s: Section<T>): SafeHtml | string =>
    s.label === undefined ? "" : html`<tr class="section"${hiddenIf(!s.rows.some(shows))}><th colspan="${columns.length}" scope="colgroup">${s.label}</th></tr>`;
  const bodyId = text === undefined ? opts.id : undefined;
  const bodies =
    filled.length === 0
      ? html`<tbody${attr("id", bodyId)}><tr><td class="muted" colspan="${columns.length}">${empty}</td></tr></tbody>`
      : filled.map((s, i) => html`<tbody class="stagger"${attr("id", i === 0 ? bodyId : undefined)}>${label(s)}${s.rows.map(row)}</tbody>`);
  const none = filled.length > 0 && !filled.some((s) => s.rows.some(shows));
  const noMatch =
    text === undefined
      ? ""
      : html`<tbody class="nomatch"${hiddenIf(!none)}><tr><td class="muted" colspan="${columns.length}">No items match ‘<span data-q>${(opts.query ?? "").trim()}</span>’</td></tr></tbody>`;
  const sortable = columns.some((c) => c.sort !== undefined) ? html` data-sortable` : "";
  return html`<div class="scroll"><table${attr("id", text === undefined ? null : opts.id)}${sortable}>
<thead><tr>${columns.map(headCell)}</tr></thead>
${bodies}${noMatch}</table></div>`;
}

export const table = <T>(columns: readonly Column<T>[], rows: readonly T[], empty = "Nothing yet.", opts?: TableOptions<T>): SafeHtml =>
  sectionedTable(columns, [{ rows }], empty, opts);

export interface Segment {
  value: number;
  tone: Tone;
}

export interface Bar {
  label: string;
  segments: Segment[];
  /** Text after the bar; defaults to the sum of the segments. */
  note?: string;
}

/** Charts are drawn at 1:1 (never scaled down), so their text renders at `BODY_FONT_PX`. */
export const CHART_WIDTH = 560;
const LABEL_WIDTH = 190;
const NOTE_WIDTH = 76;
const ROW_HEIGHT = 26;
const BAR_HEIGHT = 16;
const BAR_TOP = 5;
const TEXT_BASELINE = 18;
const MAX_LABEL = 24;

const clip = (text: string): string => (text.length > MAX_LABEL ? `…${text.slice(-(MAX_LABEL - 1))}` : text);

export const segmentTotal = (segments: readonly Segment[]): number => segments.reduce((s, x) => s + x.value, 0);

/** A horizontal stacked bar chart as inline SVG; `max` defaults to the largest bar. */
export function barChart(title: string, bars: readonly Bar[], max?: number): SafeHtml {
  if (bars.length === 0) return html`<figure class="chart"><figcaption>${title}</figcaption><p class="empty">Nothing yet.</p></figure>`;
  const top = Math.max(max ?? 0, ...bars.map((b) => segmentTotal(b.segments)), 1);
  const span = CHART_WIDTH - LABEL_WIDTH - NOTE_WIDTH;
  const height = bars.length * ROW_HEIGHT;
  const rows = bars.map((b, i) => {
    const y = i * ROW_HEIGHT;
    let x = LABEL_WIDTH;
    const rects = b.segments
      .filter((s) => s.value > 0)
      .map((s) => {
        const w = Math.max(1, (s.value / top) * span);
        const r = html`<rect class="${s.tone}" x="${x.toFixed(1)}" y="${y + BAR_TOP}" width="${w.toFixed(1)}" height="${BAR_HEIGHT}" rx="2"><title>${b.label}: ${s.value}</title></rect>`;
        x += w;
        return r;
      });
    const baseline = y + TEXT_BASELINE;
    return html`<g><text class="label" x="${LABEL_WIDTH - 8}" y="${baseline}" text-anchor="end"><title>${b.label}</title>${clip(b.label)}</text>${rects}<text class="value" x="${x + 8}" y="${baseline}">${b.note ?? String(segmentTotal(b.segments))}</text></g>`;
  });
  return html`<figure class="chart"><figcaption>${title}</figcaption><div class="scroll"><svg viewBox="0 0 ${CHART_WIDTH} ${height}" width="${CHART_WIDTH}" height="${height}" role="img" aria-label="${title}">${rows}</svg></div></figure>`;
}

/** The page's place in the nav; `run` resolves to Live or Runs, `item` and `none` mark no entry. */
export type NavKey = "overview" | "live" | "runs" | "reports" | "run" | "item" | "bench" | "adapt" | "touch" | "ask" | "usage" | "none";

export interface Crumb {
  label: string;
  href?: string;
}

export interface PageParts {
  title: string;
  active: NavKey;
  body: SafeHtml;
  /** Trusted script for this page, run after the shared one under the same nonce. */
  script?: string;
  /** The breadcrumb; defaults to the title alone. */
  crumbs?: Crumb[];
  /** On a run page, the run shown: the Live entry is active when it is the live run. */
  runId?: string;
  /** Shows the date range control in the topbar. */
  ranged?: boolean;
}

/** What the shell shows around every page. */
export interface ShellInfo {
  /** owner/name of the target repo, or null when unknown. */
  repo: string | null;
  lastEventUtc: string | null;
  /** The run the Live entry opens: the run still going, else the newest night, else the newest run. */
  liveRunId: string | null;
  /** The date range control of a ranged page; null when the page has none. */
  range?: RangeInfo | null;
  /** The query (`from=..&to=..`) the sidebar links carry; empty for All. */
  rangeQuery?: string;
  /** Finished live runs not opened yet. */
  unseen?: number;
}

export interface NavEntry {
  key: NavKey;
  href: string | null;
  label: string;
  icon: IconName;
  /** A count shown as an amber dot beside the label. */
  count?: number;
}

const withQuery = (href: string, qs: string): string => (qs === "" ? href : `${href}?${qs}`);

/** The nav entries; the links keep the range query `qs`, and Runs shows the `unseen` count. */
export function navEntries(liveRunId: string | null, qs = "", unseen = 0): NavEntry[] {
  return [
    { key: "overview", href: withQuery("/", qs), label: "Overview", icon: "overview" },
    { key: "live", href: liveRunId === null ? null : runHref(liveRunId), label: "Live", icon: "live" },
    { key: "runs", href: withQuery("/runs", qs), label: "Runs", icon: "runs", count: unseen },
    { key: "reports", href: withQuery("/reports", qs), label: "Reports", icon: "reports" },
    { key: "bench", href: "/bench", label: "Benchmarks", icon: "bench" },
    { key: "adapt", href: "/adapt", label: "Self-improvement", icon: "bench" },
    { key: "touch", href: withQuery("/touch", qs), label: "Touch points", icon: "touch" },
    { key: "ask", href: "/ask", label: "Ask the crew", icon: "ask" },
  ];
}

/** The monitoring entry, in its own group under the crew's pages. */
export const USAGE_NAV: NavEntry = { key: "usage", href: "/usage", label: "Usage", icon: "usage" };

/** The nav entry a page belongs to: a run page is Live when it shows the live run, else Runs; an item page none. */
export function activeNav(parts: Pick<PageParts, "active" | "runId">, liveRunId: string | null): NavKey | null {
  if (parts.active === "run") return parts.runId !== undefined && parts.runId === liveRunId ? "live" : "runs";
  return parts.active === "item" || parts.active === "none" ? null : parts.active;
}

/** The live pill text: running, or idle with the time of the last event (to the minute). */
export function liveText(alive: boolean, lastEventUtc: string | null): string {
  if (alive) return "Crew running";
  return lastEventUtc === null ? "Idle" : `Idle · last run ${shortTime(lastEventUtc).slice(0, 16)}`;
}

function navItem(e: NavEntry, current: boolean): SafeHtml {
  const dot = e.count === undefined || e.count <= 0 ? "" : html`<span class="new-dot" title="${e.count} not seen yet">${e.count}<span class="sr"> not seen yet</span></span>`;
  const inner = html`${icon(e.icon)}<span class="lbl">${e.label}</span>${dot}`;
  if (e.href === null) return html`<li><span class="off" aria-disabled="true" title="${e.label}: no runs yet">${inner}</span></li>`;
  return html`<li><a href="${e.href}" title="${e.label}"${attr("aria-current", current ? "page" : null)}>${inner}</a></li>`;
}

function crumbs(list: readonly Crumb[]): SafeHtml {
  return html`<nav class="crumbs" aria-label="Breadcrumb"><ol>${list.map((c, i) =>
    i === list.length - 1 || c.href === undefined ? html`<li${attr("aria-current", i === list.length - 1 ? "page" : null)}>${c.label}</li>` : html`<li>${link(c.href, c.label)}</li>`,
  )}</ol></nav>`;
}

/** The range control: presets, custom dates, and the active range as a chip with an × to clear it. */
export function rangeControl(r: RangeInfo): SafeHtml {
  const presets = r.presets.map((p) => (p.active ? html`<span aria-current="true">${p.label}</span>` : link(p.href, p.label)));
  const custom = html`<span class="range-custom"><input type="date" data-range-from value="${r.from}" aria-label="From date"><input type="date" data-range-to value="${r.to}" aria-label="To date"><button type="button" class="btn${r.custom ? " primary" : ""}" data-range-apply>Custom</button></span>`;
  const chip = r.chip === null ? "" : html`<span class="chip range-chip">${r.chip}<a href="${r.clearHref}" aria-label="Clear the date range" title="Clear">×</a></span>`;
  const note = r.note === null ? "" : html`<span class="small muted" role="status">${r.note}</span>`;
  const options = r.presets.map((p) => html`<option value="${p.href}"${p.active ? " selected" : ""}>${p.label}</option>`);
  const select = html`<select class="range-select" data-range-select aria-label="Date range">${options}<option value="custom"${r.custom ? " selected" : ""}>Custom</option></select>`;
  return html`<div class="range" role="group" aria-label="Date range"${r.custom ? " data-custom" : ""}><div class="seg">${presets}</div>${select}${custom}${chip}${note}</div>`;
}

export function layout(parts: PageParts, nav: NavTargets, alive: boolean, nonce: string, shell?: ShellInfo): string {
  const info = shell ?? { repo: null, lastEventUtc: null, liveRunId: nav.latestRunId };
  const active = activeNav(parts, info.liveRunId);
  const on = alive ? "on" : "";
  const state = liveText(alive, info.lastEventUtc);
  return html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${parts.title} · Debt Crew</title><style nonce="${nonce}">${new SafeHtml(STYLE)}</style></head>
<body><a class="sr skip" href="#main">Skip to content</a>${SVG_DEFS}<div class="shell">
<aside class="side" aria-label="Sidebar"><a class="brand" href="/" title="Debt Crew">${new SafeHtml(LOGO_SVG)}<span class="lbl">Debt Crew</span></a>
<nav><ul>${navEntries(info.liveRunId, info.rangeQuery ?? "", info.unseen ?? 0).map((e) => navItem(e, e.key === active))}</ul></nav>
<nav class="nav-sub" aria-label="Monitoring"><ul>${navItem(USAGE_NAV, active === "usage")}</ul></nav>
<div class="side-foot"><div class="repo" title="Target repo">${icon("repo")}<span class="lbl mono">${info.repo ?? "no target repo"}</span></div>
<div class="status ${on}" data-live="short" title="${state}"><span class="dot"></span><span class="lbl" data-live-text>${alive ? state : "Idle"}</span></div></div></aside>
<div class="main"><header class="top">${crumbs(parts.crumbs ?? [{ label: parts.title }])}
${parts.ranged === true && info.range ? rangeControl(info.range) : ""}<span class="pill ${on}" data-live><span class="dot"></span><span data-live-text>${state}</span></span></header>
<main class="content" id="main">${parts.body}</main></div></div>
<script nonce="${nonce}">${new SafeHtml(SHELL_SCRIPT + LIST_SCRIPT + (parts.script ?? ""))}</script></body></html>`.value;
}
