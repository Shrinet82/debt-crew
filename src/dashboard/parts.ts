import type { ItemMetrics, Scope } from "./data.js";
import { attr, html, icon, link, askHref, searchBox, matchesQuery, sectionedTable, type Column, type SafeHtml, type Section, type Tone } from "./html.js";
import { barSvg, compact, duration, usd } from "./viz.js";

export const DASH = html`<span class="muted">–</span>`;

export interface Live {
  src: string;
  k: string;
  f?: string;
}

/** Attributes the page script fills from the JSON API; numbers carry their value so changes can tween. */
export const liveAttrs = (live: Live | undefined, value: unknown): SafeHtml =>
  live === undefined
    ? html``
    : html` data-src="${live.src}" data-k="${live.k}"${attr("data-f", live.f)}${attr("data-v", typeof value === "number" ? value : null)}`;

/** A live value; while it is unknown, an inline skeleton the first poll replaces. */
export const liveSpan = (value: string | number | null | undefined, live: Live, cls = ""): SafeHtml =>
  value === null || value === undefined
    ? html`<span class="skel inline"${liveAttrs(live, null)}></span>`
    : html`<span class="${cls}"${liveAttrs(live, value)}>${value}</span>`;

export interface KpiOptions {
  tone?: Tone | "";
  live?: Live;
  raw?: number | null;
  hero?: boolean;
  /** A quiet line under the label. */
  sub?: string;
}

export function kpi(label: string, value: SafeHtml | string | number, opts: KpiOptions = {}): SafeHtml {
  return html`<div class="kpi${opts.hero === true ? " hero" : ""}"><div class="v ${opts.tone ?? ""}"${liveAttrs(opts.live, opts.raw ?? value)}>${value}</div><div class="k">${label}</div>${
    opts.sub === undefined ? "" : html`<div class="sub">${opts.sub}</div>`
  }</div>`;
}

/** Live runs only, or bench runs too. */
export function segmented(base: string, scope: Scope): SafeHtml {
  const opt = (s: Scope, text: string): SafeHtml =>
    s === scope ? html`<span aria-current="true">${text}</span>` : link(s === "live" ? base : `${base}?bench=1`, text);
  return html`<div class="seg" role="group" aria-label="Runs counted">${opt("live", "Live runs only")}${opt("all", "Include bench runs")}</div>`;
}

export const askButton = (question: string): SafeHtml => html`<a class="btn" href="${askHref(question)}">${icon("ask")}Ask about this</a>`;

export const pageHead = (title: SafeHtml | string, meta: SafeHtml | string, actions: SafeHtml | string = ""): SafeHtml =>
  html`<div class="page-head"><div>${title}${meta === "" ? "" : html`<div class="meta">${meta}</div>`}</div><div class="actions">${actions}</div></div>`;

export const card = (title: string, body: SafeHtml, aside: SafeHtml | string = "", cls = "card"): SafeHtml =>
  html`<section class="${cls}"><div class="card-head"><h2>${title}</h2>${aside}</div>${body}</section>`;

/** A card that takes a full-width row of its own. */
export const WIDE = "card wide";

/** Content that scrolls inside its panel when the page fits the viewport; focusable for the keyboard. */
export const scrollBox = (label: string, body: SafeHtml): SafeHtml => html`<div class="pscroll" tabindex="0" aria-label="${label}">${body}</div>`;

/** A card whose body scrolls inside it. */
export const panel = (title: string, body: SafeHtml, aside: SafeHtml | string = "", cls = "card"): SafeHtml => card(title, scrollBox(title, body), aside, cls);

/** The page body in the viewport-filling layout; `kind` names its arrangement. */
export const fit = (kind: string, body: SafeHtml): SafeHtml => html`<div class="fit f-${kind}">${body}</div>`;

/** The page body in normal flow, for a page with too much to fit one screen; its long lists keep their own inner scroll. */
export const flow = (kind: string, body: SafeHtml): SafeHtml => html`<div class="flow f-${kind}">${body}</div>`;

/** A figure with a table beside it when both fit on one line, else under it. */
export const split = (figure: SafeHtml, side: SafeHtml): SafeHtml => html`<div class="split">${figure}<div class="split-side">${side}</div></div>`;

export const reasonCell = (code: string | null): SafeHtml => (code === null ? DASH : html`<code>${code}</code>`);
export const num = <T>(head: string, cell: (row: T) => unknown, sort?: (row: T) => number | string | null): Column<T> => ({ head, cell, num: true, sort });
export const col = <T>(head: string, cell: (row: T) => unknown, sort?: (row: T) => number | string | null): Column<T> => ({ head, cell, sort });

export interface ListSpec<T> {
  /** The table id the search box and count point at. */
  id: string;
  title: string;
  columns: readonly Column<T>[];
  sections: readonly Section<T>[];
  /** What the search matches in a row: see `searchText`. */
  text: (row: T) => string;
  query: string;
  empty: string;
  /** Says what can be searched, for assistive tech. */
  searchLabel: string;
  aside?: SafeHtml | string;
  cls?: string;
  /** The page's main list: its search box answers to "/" and keeps ?q= in the URL. */
  main?: boolean;
}

/** A searchable, sortable list in a scrolling panel, with the search box and "12 of 40" in its header. */
export function listPanel<T>(spec: ListSpec<T>): SafeHtml {
  const rows = spec.sections.flatMap((s) => s.rows);
  const shown = rows.filter((r) => matchesQuery(spec.text(r), spec.query)).length;
  const search = searchBox(spec.id, spec.searchLabel, { shown, total: rows.length }, spec.query, spec.main ?? true);
  const body = sectionedTable(spec.columns, spec.sections, spec.empty, { id: spec.id, text: spec.text, query: spec.query });
  return panel(`${spec.title} (${rows.length})`, body, html`<div class="head-tools">${spec.aside ?? ""}${search}</div>`, spec.cls);
}

const COST_NOTE = "Estimate: the fixer runs on a subscription, so this is a local estimate, not a bill.";

const cachedShare = (m: ItemMetrics): string => {
  const u = m.usage;
  if (u.inputTokens === 0) return "no input tokens";
  return `${((u.cachedInputTokens / u.inputTokens) * 100).toFixed(1)}% of input cached (${u.cachedInputTokens} of ${u.inputTokens})`;
};

/**
 * Time to fix (with a small bar against the longest row), tokens, estimated cost and lines changed, from
 * `metricsOf`; a dash where a row has none.
 */
export function metricColumns<T>(rows: readonly T[], metricsOf: (row: T) => ItemMetrics | undefined): Column<T>[] {
  const longest = Math.max(1, ...rows.map((r) => metricsOf(r)?.timeToFixMs ?? 0));
  const used = (r: T): ItemMetrics | undefined => {
    const m = metricsOf(r);
    return m !== undefined && m.usage.calls > 0 ? m : undefined;
  };
  const time = (r: T): SafeHtml => {
    const ms = metricsOf(r)?.timeToFixMs ?? null;
    return ms === null ? DASH : html`<span class="inbar">${barSvg([{ value: ms, tone: "solid" }], longest)}<span>${duration(ms)}</span></span>`;
  };
  return [
    num("time to fix", time, (r) => metricsOf(r)?.timeToFixMs ?? null),
    num("tokens", (r) => {
      const m = used(r);
      return m === undefined ? DASH : html`<span title="${cachedShare(m)}">${compact(m.tokens)}</span>`;
    }, (r) => used(r)?.tokens ?? null),
    { ...num("cost", (r: T) => { const m = used(r); return m === undefined ? DASH : usd(m.usage.costUsd); }, (r: T) => used(r)?.usage.costUsd ?? null), title: COST_NOTE },
    num("lines changed", (r) => metricsOf(r)?.linesChanged ?? DASH, (r) => metricsOf(r)?.linesChanged ?? null),
  ];
}
