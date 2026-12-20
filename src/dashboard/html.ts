import { SHELL_SCRIPT } from "./client.js";
import type { NavTargets } from "./data.js";
import { iconSvg, LOGO_SVG, type IconName } from "./icons.js";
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
export const runHref = (id: string): string => `/runs/${encodeURIComponent(id)}`;
export const askHref = (question: string): string => `/ask?q=${encodeURIComponent(question)}`;

export function prLink(prNumber: number | null, url: string | null): SafeHtml {
  if (prNumber === null) return DASH;
  return url === null ? html`#${prNumber}` : html`<a href="${url}" rel="noreferrer">#${prNumber}</a>`;
}

export const icon = (name: IconName): SafeHtml => new SafeHtml(iconSvg(name));

export type Tone = "kept" | "rejected" | "repaired" | "muted";

export const badge = (tone: Tone, text: string): SafeHtml => html`<span class="badge ${tone}">${text}</span>`;

/** The tone of a final result: kept, kept after a repair, rejected, or not decided. */
export function verdictTone(verdict: string | null, attempts: number): Tone {
  if (verdict === null) return "muted";
  if (verdict !== "KEEP") return "rejected";
  return attempts > 1 ? "repaired" : "kept";
}

const VERDICT_WORDS: Readonly<Record<Tone, string>> = { kept: "kept", repaired: "kept after repair", rejected: "rejected", muted: "pending" };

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
}

export interface Section<T> {
  /** A quiet label row above the section's rows. */
  label?: string;
  rows: readonly T[];
}

const numClass = <T>(c: Column<T>): string | false => (c.num === true ? "num" : false);

/** A table split into labelled sections, each its own body; one empty row when every section is empty. */
export function sectionedTable<T>(columns: readonly Column<T>[], sections: readonly Section<T>[], empty = "Nothing yet.", id?: string): SafeHtml {
  const filled = sections.filter((s) => s.rows.length > 0);
  const bodies =
    filled.length === 0
      ? html`<tbody${attr("id", id)}><tr><td class="muted" colspan="${columns.length}">${empty}</td></tr></tbody>`
      : filled.map(
          (s, i) => html`<tbody class="stagger"${attr("id", i === 0 ? id : undefined)}>${
            s.label === undefined ? "" : html`<tr class="section"><th colspan="${columns.length}" scope="colgroup">${s.label}</th></tr>`
          }${s.rows.map((r) => html`<tr>${columns.map((c) => html`<td class="${numClass(c)}">${c.cell(r)}</td>`)}</tr>`)}</tbody>`,
        );
  return html`<div class="scroll"><table>
<thead><tr>${columns.map((c) => html`<th class="${numClass(c)}">${c.head}</th>`)}</tr></thead>
${bodies}</table></div>`;
}

export const table = <T>(columns: readonly Column<T>[], rows: readonly T[], empty = "Nothing yet.", id?: string): SafeHtml =>
  sectionedTable(columns, [{ rows }], empty, id);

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
export type NavKey = "overview" | "live" | "runs" | "run" | "item" | "bench" | "touch" | "ask" | "none";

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
}

/** What the shell shows around every page. */
export interface ShellInfo {
  /** owner/name of the target repo, or null when unknown. */
  repo: string | null;
  lastEventUtc: string | null;
  /** The run the Live entry opens: the run still going, else the newest night, else the newest run. */
  liveRunId: string | null;
}

interface NavEntry {
  key: NavKey;
  href: string | null;
  label: string;
  icon: IconName;
}

export function navEntries(liveRunId: string | null): NavEntry[] {
  return [
    { key: "overview", href: "/", label: "Overview", icon: "overview" },
    { key: "live", href: liveRunId === null ? null : runHref(liveRunId), label: "Live", icon: "live" },
    { key: "runs", href: "/runs", label: "Runs", icon: "runs" },
    { key: "bench", href: "/bench", label: "Benchmarks", icon: "bench" },
    { key: "touch", href: "/touch", label: "Touch points", icon: "touch" },
    { key: "ask", href: "/ask", label: "Ask the crew", icon: "ask" },
  ];
}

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
  const inner = html`${icon(e.icon)}<span class="lbl">${e.label}</span>`;
  if (e.href === null) return html`<li><span class="off" aria-disabled="true" title="${e.label}: no runs yet">${inner}</span></li>`;
  return html`<li><a href="${e.href}" title="${e.label}"${attr("aria-current", current ? "page" : null)}>${inner}</a></li>`;
}

function crumbs(list: readonly Crumb[]): SafeHtml {
  return html`<nav class="crumbs" aria-label="Breadcrumb"><ol>${list.map((c, i) =>
    i === list.length - 1 || c.href === undefined ? html`<li${attr("aria-current", i === list.length - 1 ? "page" : null)}>${c.label}</li>` : html`<li>${link(c.href, c.label)}</li>`,
  )}</ol></nav>`;
}

export function layout(parts: PageParts, nav: NavTargets, alive: boolean, nonce: string, shell?: ShellInfo): string {
  const info = shell ?? { repo: null, lastEventUtc: null, liveRunId: nav.latestRunId };
  const active = activeNav(parts, info.liveRunId);
  const on = alive ? "on" : "";
  const state = liveText(alive, info.lastEventUtc);
  return html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${parts.title} · Debt Crew</title><style nonce="${nonce}">${new SafeHtml(STYLE)}</style></head>
<body><a class="sr skip" href="#main">Skip to content</a><div class="shell">
<aside class="side" aria-label="Sidebar"><a class="brand" href="/" title="Debt Crew">${new SafeHtml(LOGO_SVG)}<span class="lbl">Debt Crew</span></a>
<nav><ul>${navEntries(info.liveRunId).map((e) => navItem(e, e.key === active))}</ul></nav>
<div class="side-foot"><div class="repo" title="Target repo">${icon("repo")}<span class="lbl mono">${info.repo ?? "no target repo"}</span></div>
<div class="status ${on}" data-live="short" title="${state}"><span class="dot"></span><span class="lbl" data-live-text>${alive ? state : "Idle"}</span></div></div></aside>
<div class="main"><header class="top">${crumbs(parts.crumbs ?? [{ label: parts.title }])}
<span class="pill ${on}" data-live><span class="dot"></span><span data-live-text>${state}</span></span></header>
<main class="content" id="main">${parts.body}</main></div></div>
<script nonce="${nonce}">${new SafeHtml(SHELL_SCRIPT + (parts.script ?? ""))}</script></body></html>`.value;
}
