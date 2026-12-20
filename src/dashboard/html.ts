import type { NavTargets } from "./data.js";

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

export const pct = (v: number | null | undefined, digits = 1): string =>
  v === null || v === undefined ? "n/a" : `${(v * 100).toFixed(digits)}%`;

export const fixed = (v: number | null | undefined, digits = 2): string =>
  v === null || v === undefined ? "n/a" : v.toFixed(digits);

/** An ISO time as `YYYY-MM-DD HH:MM:SS` UTC, with the full value as a tooltip. */
export function time(iso: string | null | undefined): SafeHtml {
  if (!iso) return html`<span class="muted">–</span>`;
  const short = iso.replace("T", " ").replace(/\.\d+Z?$|Z$/, "");
  return html`<time datetime="${iso}" title="${iso}">${short}</time>`;
}

export const link = (href: string, text: unknown): SafeHtml => html`<a href="${href}">${text}</a>`;

export const itemHref = (id: string): string => `/items/${encodeURIComponent(id)}`;
export const runHref = (id: string): string => `/runs/${encodeURIComponent(id)}`;
export const askHref = (question: string): string => `/ask?q=${encodeURIComponent(question)}`;

export function prLink(prNumber: number | null, url: string | null): SafeHtml {
  if (prNumber === null) return html`<span class="muted">–</span>`;
  return url === null ? html`#${prNumber}` : html`<a href="${url}" rel="noreferrer">#${prNumber}</a>`;
}

export type Tone = "kept" | "rejected" | "repaired" | "muted";

export const badge = (tone: Tone, text: string): SafeHtml => html`<span class="badge ${tone}">${text}</span>`;

/** The final result of an item: kept, kept after a repair, rejected, or not tried yet. */
export function verdictBadge(verdict: string | null, attempts: number): SafeHtml {
  if (verdict === null) return badge("muted", attempts === 0 ? "not tried" : "pending");
  if (verdict !== "KEEP") return badge("rejected", "rejected");
  return attempts > 1 ? badge("repaired", "kept after repair") : badge("kept", "kept");
}

export interface Column<T> {
  head: string;
  cell: (row: T) => unknown;
  num?: boolean;
}

export function table<T>(columns: readonly Column<T>[], rows: readonly T[], empty = "Nothing yet.", id?: string): SafeHtml {
  const cls = (c: Column<T>): string | false => (c.num === true ? "num" : false);
  return html`<div class="scroll"><table>
<thead><tr>${columns.map((c) => html`<th class="${cls(c)}">${c.head}</th>`)}</tr></thead>
<tbody${id === undefined ? "" : new SafeHtml(` id="${esc(id)}"`)}>${
    rows.length === 0
      ? html`<tr><td class="muted" colspan="${columns.length}">${empty}</td></tr>`
      : rows.map((r) => html`<tr>${columns.map((c) => html`<td class="${cls(c)}">${c.cell(r)}</td>`)}</tr>`)
  }</tbody></table></div>`;
}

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

/** The body and table text size; chart text uses it too. */
export const BODY_FONT_PX = 14;
/** Charts are drawn at 1:1 (never scaled down), so their text renders at `BODY_FONT_PX`. */
export const CHART_WIDTH = 560;
const LABEL_WIDTH = 190;
const NOTE_WIDTH = 76;
const ROW_HEIGHT = 26;
const BAR_HEIGHT = 16;
const BAR_TOP = 5;
const TEXT_BASELINE = 18;
const MAX_LABEL = 24;
/** A chart box: the drawing plus padding and border. */
const CHART_BOX = CHART_WIDTH + 28;

const clip = (text: string): string => (text.length > MAX_LABEL ? `…${text.slice(-(MAX_LABEL - 1))}` : text);

/** A horizontal stacked bar chart as inline SVG; `max` defaults to the largest bar. */
export function barChart(title: string, bars: readonly Bar[], max?: number): SafeHtml {
  if (bars.length === 0) return html`<figure class="chart"><figcaption>${title}</figcaption><p class="muted">Nothing yet.</p></figure>`;
  const total = (b: Bar): number => b.segments.reduce((s, x) => s + x.value, 0);
  const top = Math.max(max ?? 0, ...bars.map(total), 1);
  const span = CHART_WIDTH - LABEL_WIDTH - NOTE_WIDTH;
  const height = bars.length * ROW_HEIGHT;
  const rows = bars.map((b, i) => {
    const y = i * ROW_HEIGHT;
    let x = LABEL_WIDTH;
    const rects = b.segments
      .filter((s) => s.value > 0)
      .map((s) => {
        const w = Math.max(1, (s.value / top) * span);
        const r = html`<rect class="${s.tone}" x="${x.toFixed(1)}" y="${y + BAR_TOP}" width="${w.toFixed(1)}" height="${BAR_HEIGHT}"><title>${b.label}: ${s.value}</title></rect>`;
        x += w;
        return r;
      });
    const baseline = y + TEXT_BASELINE;
    return html`<g><text class="label" x="${LABEL_WIDTH - 6}" y="${baseline}" text-anchor="end"><title>${b.label}</title>${clip(b.label)}</text>${rects}<text class="value" x="${x + 6}" y="${baseline}">${b.note ?? String(total(b))}</text></g>`;
  });
  return html`<figure class="chart"><figcaption>${title}</figcaption><div class="scroll"><svg viewBox="0 0 ${CHART_WIDTH} ${height}" width="${CHART_WIDTH}" height="${height}" role="img" aria-label="${title}">${rows}</svg></div></figure>`;
}

export type NavKey = "overview" | "runs" | "run" | "item" | "bench" | "touch" | "ask";

export interface PageParts {
  title: string;
  active: NavKey;
  body: SafeHtml;
  /** Trusted script for this page, run after the shared one under the same nonce. */
  script?: string;
}

const STYLE = `
:root{color-scheme:light dark;--bg:#fff;--fg:#1f2328;--muted:#656d76;--line:#d0d7de;--panel:#f6f8fa;--link:#0969da;
--kept:#1a7f37;--rejected:#cf222e;--repaired:#bf8700;--off:#8c959f}
@media (prefers-color-scheme:dark){:root{--bg:#0d1117;--fg:#e6edf3;--muted:#8b949e;--line:#30363d;--panel:#161b22;
--link:#58a6ff;--kept:#3fb950;--rejected:#f85149;--repaired:#d29922;--off:#6e7681}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:${BODY_FONT_PX}px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif}
a{color:var(--link);text-decoration:none}a:hover{text-decoration:underline}
header{display:flex;align-items:center;gap:20px;padding:10px 24px;border-bottom:1px solid var(--line);background:var(--panel);position:sticky;top:0}
header .brand{font-weight:600;display:flex;align-items:center;gap:8px}
nav{display:flex;gap:4px;flex-wrap:wrap}
nav a{padding:4px 10px;border-radius:6px;color:var(--fg)}nav a.active{background:var(--line)}
nav span{padding:4px 10px;color:var(--muted)}
.dot{width:10px;height:10px;border-radius:50%;display:inline-block;background:var(--off)}.dot.on{background:var(--kept)}
main{padding:16px 24px 48px;max-width:1280px}
h1{font-size:20px;margin:4px 0 12px}h2{font-size:16px;margin:24px 0 8px}h3{font-size:14px;margin:16px 0 6px}
.muted{color:var(--muted)}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px}
.card{border:1px solid var(--line);border-radius:8px;padding:10px 12px;background:var(--panel)}
.card .k{font-size:12px;color:var(--muted)}.card .v{font-size:22px;font-weight:600;font-variant-numeric:tabular-nums}
.card .v.kept{color:var(--kept)}.card .v.rejected{color:var(--rejected)}.card .v.repaired{color:var(--repaired)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(${CHART_BOX}px,100%),1fr));gap:16px}
.chart{margin:0;border:1px solid var(--line);border-radius:8px;padding:10px 12px}
.chart figcaption{font-weight:600;margin-bottom:6px}
.chart text{fill:var(--fg);font-size:${BODY_FONT_PX}px}.chart text.value{fill:var(--muted)}
rect.kept{fill:var(--kept)}rect.rejected{fill:var(--rejected)}rect.repaired{fill:var(--repaired)}rect.muted{fill:var(--off)}
.scroll{overflow-x:auto}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
th,td{padding:4px 8px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{font-weight:600;color:var(--muted);font-size:12px}
.num{text-align:right;white-space:nowrap}
.badge{display:inline-block;padding:0 8px;border-radius:10px;font-size:12px;border:1px solid currentColor;white-space:nowrap}
.badge.kept{color:var(--kept)}.badge.rejected{color:var(--rejected)}.badge.repaired{color:var(--repaired)}.badge.muted{color:var(--muted)}
pre{background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:8px 10px;overflow:auto;max-height:420px;font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
code{font:12px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
details summary{cursor:pointer;color:var(--muted)}
.attempt{border:1px solid var(--line);border-radius:8px;padding:4px 14px 12px;margin:12px 0}
dl.facts{display:grid;grid-template-columns:max-content 1fr;gap:2px 16px;margin:0}dl.facts dt{color:var(--muted)}dl.facts dd{margin:0}
.toggle a,.toggle strong{margin-right:12px}
.chat{display:flex;flex-direction:column;gap:10px;margin:12px 0;max-width:860px}
.turn{border:1px solid var(--line);border-radius:8px;padding:6px 12px}.turn p{margin:4px 0}
.turn.you{background:var(--panel);align-self:flex-end}.turn.error{color:var(--rejected)}
.answer{white-space:pre-wrap;margin:4px 0}.small{font-size:12px}
textarea{width:100%;max-width:860px;font:inherit;padding:6px 8px;background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:6px}
`;

/** Polls the JSON API every 5 seconds: the live dot everywhere, the overview and now panels where shown. */
const SCRIPT = `
(() => {
  const pct = (v) => (v === null || v === undefined ? "n/a" : (v * 100).toFixed(1) + "%");
  const get = (o, path) => path.split(".").reduce((a, k) => (a === null || a === undefined ? a : a[k]), o);
  const fill = (src, data) => {
    for (const el of document.querySelectorAll('[data-src="' + src + '"]')) {
      const v = get(data, el.dataset.k);
      el.textContent = el.dataset.f === "pct" ? pct(v) : v === null || v === undefined ? "–" : String(v);
    }
  };
  const cell = (row, text, href) => {
    const td = row.insertCell();
    if (text === null || text === undefined) return;
    if (href) {
      const a = document.createElement("a");
      a.href = href;
      a.textContent = String(text);
      td.append(a);
    } else td.textContent = String(text);
  };
  const json = async (path) => (await fetch(path, { headers: { accept: "application/json" } })).json();
  async function tick() {
    try {
      const now = await json("/api/now");
      const dot = document.getElementById("live");
      if (dot) {
        dot.className = "dot " + (now.alive ? "on" : "off");
        dot.title = now.alive ? "crew looks alive" : "no recent events";
      }
      fill("now", now);
      const body = document.getElementById("events");
      if (body) {
        body.replaceChildren();
        for (const e of now.events) {
          const row = body.insertRow();
          cell(row, e.tsUtc.replace("T", " ").replace(/\\.\\d+Z?$|Z$/, ""));
          cell(row, e.runId, e.runId ? "/runs/" + encodeURIComponent(e.runId) : null);
          cell(row, e.type);
          cell(row, e.itemId, e.itemId ? "/items/" + encodeURIComponent(e.itemId) : null);
          cell(row, e.attempt);
          cell(row, e.step);
          cell(row, e.detail);
        }
      }
      if (document.querySelector('[data-src="overview"]')) fill("overview", await json("/api/overview" + location.search));
    } catch {
      const dot = document.getElementById("live");
      if (dot) dot.className = "dot off";
    }
  }
  setInterval(tick, 5000);
})();
`;

export function layout(parts: PageParts, nav: NavTargets, alive: boolean, nonce: string): string {
  const item = (key: NavKey, href: string | null, text: string): SafeHtml =>
    href === null ? html`<span>${text}</span>` : html`<a class="${parts.active === key && "active"}" href="${href}">${text}</a>`;
  return html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${parts.title} · Debt Crew</title><style nonce="${nonce}">${new SafeHtml(STYLE)}</style></head>
<body><header><div class="brand"><span id="live" class="dot ${alive ? "on" : "off"}" title="${alive ? "crew looks alive" : "no recent events"}"></span>Debt Crew</div>
<nav>${item("overview", "/", "Overview")}${item("runs", "/runs", "Runs")}${item("run", nav.latestRunId === null ? null : runHref(nav.latestRunId), "Latest run")}${item("item", nav.latestItemId === null ? null : itemHref(nav.latestItemId), "Latest item")}${item("bench", "/bench", "Benchmarks")}${item("touch", "/touch", "Touch points")}${item("ask", "/ask", "Ask")}</nav></header>
<main>${parts.body}</main>
<script nonce="${nonce}">${new SafeHtml(SCRIPT + (parts.script ?? ""))}</script></body></html>`.value;
}
