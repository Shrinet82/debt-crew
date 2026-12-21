import type { StepView } from "./data.js";
import { attr, html, pct, segmentTotal, type SafeHtml, type Segment, type Tone } from "./html.js";

/** Text cut in the middle to at most `max` characters, keeping more of the end (the file name). */
export function middle(text: string, max = 40): string {
  if (text.length <= max) return text;
  const head = Math.floor((max - 1) / 3);
  return `${text.slice(0, head)}…${text.slice(text.length - (max - 1 - head))}`;
}

/** A path as its directory and base name: `dir` is everything up to and including the last slash. */
export function splitPath(path: string): { dir: string; base: string } {
  const at = path.lastIndexOf("/");
  return { dir: path.slice(0, at + 1), base: path.slice(at + 1) };
}

/**
 * A path in mono: the base name in the text colour, its directory muted before it. When the cell is too
 * narrow the directory is cut first, at its start; the base name is never cut. The whole path is the tooltip.
 */
export function pathText(path: string): SafeHtml {
  const { dir, base } = splitPath(path);
  const head = dir === "" ? "" : html`<span class="dir"><bdi>${dir}</bdi></span>`;
  return html`<span class="path mono" title="${path}">${head}<span class="base">${base}</span></span>`;
}

const pad2 = (n: number): string => String(n).padStart(2, "0");

/** A length of time as `45s`, `14m 05s` or `6h 02m`; `n/a` when unknown. */
export function duration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "n/a";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${pad2(s % 60)}s`;
  return `${Math.floor(m / 60)}h ${pad2(m % 60)}m`;
}

/** Milliseconds from one ISO time to another, or null when either is missing or unreadable. */
export function spanMs(start: string | null | undefined, end: string | null | undefined): number | null {
  if (!start || !end) return null;
  const ms = Date.parse(end) - Date.parse(start);
  return Number.isFinite(ms) ? ms : null;
}

const scaled = (v: number, max: number): number => (max <= 0 ? 0 : Math.min(100, Math.max(0, (v / max) * 100)));
const n1 = (v: number): string => v.toFixed(1);

/** A bar of stacked segments filling `max`, stretched to its box; decorative, the numbers sit beside it. */
export function barSvg(segments: readonly Segment[], max: number): SafeHtml {
  let x = 0;
  const rects = segments
    .filter((s) => s.value > 0)
    .map((s) => {
      const w = scaled(s.value, max);
      const r = html`<rect class="${s.tone}" x="${n1(x)}" width="${n1(w)}" height="8"/>`;
      x += w;
      return r;
    });
  return html`<svg class="bar" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true" focusable="false"><rect class="track" width="100" height="8"/>${rects}</svg>`;
}

/** A small stacked bar for a table cell against `max` (its own total by default), with its counts after it. */
export const stackedCell = (segments: readonly Segment[], note: unknown, max = segmentTotal(segments)): SafeHtml =>
  html`<span class="stacked"><span class="cellbar">${barSvg(segments, max)}</span><span class="n">${note}</span></span>`;

export interface HBar {
  label: SafeHtml | string;
  /** Tooltip for the label, such as the full text. */
  title?: string;
  segments: Segment[];
  note: string;
}

/** Horizontal bars, one row each: label, bar against the largest row, note. */
export function hbars(rows: readonly HBar[], empty: string): SafeHtml {
  if (rows.length === 0) return html`<p class="empty">${empty}</p>`;
  const max = Math.max(...rows.map((r) => segmentTotal(r.segments)), 1);
  return html`<ul class="hbars stagger">${rows.map(
    (r) => html`<li><span class="l"${attr("title", r.title)}>${r.label}</span>${barSvg(r.segments, max)}<span class="n">${r.note}</span></li>`,
  )}</ul>`;
}

export interface IntervalSpec {
  point: number | null;
  low: number | null;
  high: number | null;
  /** The ends of the track; 0 to 1 (a share) by default. */
  min?: number;
  max?: number;
  /** What the bar says, for assistive tech and the tooltip. */
  label: string;
}

/** A track from min to max with the interval as a faint band and the point as a mark; zero marked when inside. */
export function intervalBar(s: IntervalSpec): SafeHtml {
  const min = s.min ?? 0;
  const max = s.max ?? 1;
  const at = (v: number): number => scaled(v - min, max - min);
  const band = s.low === null || s.high === null ? "" : html`<rect class="band" x="${n1(at(s.low))}" y="2" width="${n1(at(s.high) - at(s.low))}" height="10"/>`;
  const zero = min < 0 && max > 0 ? html`<rect class="zero" x="${n1(at(0) - 0.15)}" width="0.3" height="14"/>` : "";
  const point = s.point === null ? "" : html`<rect class="pt" x="${n1(at(s.point) - 0.6)}" width="1.2" height="14"/>`;
  return html`<svg class="ival" viewBox="0 0 100 14" preserveAspectRatio="none" role="img" aria-label="${s.label}"><title>${s.label}</title><rect class="track" y="5" width="100" height="4"/>${band}${zero}${point}</svg>`;
}

type Anchor = "start" | "middle" | "end";

/** Labels this close to a track end are anchored to that end so they stay inside. */
const EDGE_SHARE = 0.08;
const anchorAt = (v: number, preferred: Anchor): Anchor => {
  if (v < EDGE_SHARE) return "start";
  return v > 1 - EDGE_SHARE ? "end" : preferred;
};
/** A share as an SVG x position, so the figure stretches while its text keeps its size. */
const xPct = (v: number): string => `${n1(scaled(v, 1))}%`;

const AXIS_SHARES: readonly [number, Anchor][] = [
  [0, "start"],
  [0.5, "middle"],
  [1, "end"],
];

/**
 * A full-width 0 to 100% track for a share: the interval as a faint band with its ends labelled under it,
 * the point as a mark labelled above it, and 0%, 50% and 100% under the track.
 */
export function intervalFigure(s: Omit<IntervalSpec, "min" | "max">): SafeHtml {
  const text = (v: number, y: number, anchor: Anchor, words: string, cls = ""): SafeHtml =>
    html`<text${attr("class", cls === "" ? null : cls)} x="${xPct(v)}" y="${y}" text-anchor="${anchorAt(v, anchor)}">${words}</text>`;
  const hasBand = s.low !== null && s.high !== null;
  const band =
    s.low === null || s.high === null
      ? ""
      : html`<rect class="band" x="${xPct(s.low)}" y="16" width="${xPct(s.high - s.low)}" height="10"/>${text(s.low, 40, "end", pct(s.low))}${text(s.high, 40, "start", pct(s.high))}`;
  const point =
    s.point === null
      ? ""
      : html`<rect class="pt" x="${xPct(s.point)}" y="14" width="2" height="14" transform="translate(-1 0)"/>${text(s.point, 10, "middle", pct(s.point), "pv")}`;
  const axis = AXIS_SHARES.map(([v, anchor]) => text(v, hasBand ? 56 : 42, anchor, pct(v, 0), "axis"));
  return html`<svg class="ivfig" role="img" aria-label="${s.label}"><title>${s.label}</title><rect class="track" y="19" width="100%" height="4"/>${band}${point}${axis}</svg>`;
}

/** The two kept rates of a with/without pair on one line, such as `85.0 vs 95.0%`. */
export function vsLabel(withRate: number | null, withoutRate: number | null): string {
  if (withRate === null) return `n/a vs ${pct(withoutRate)}`;
  return withoutRate === null ? `${pct(withRate)} vs n/a` : `${(withRate * 100).toFixed(1)} vs ${pct(withoutRate)}`;
}

const DOT_WIDTH = 200;
const DOT_PAD = 6;

/** Two shares on one 0 to 100% line: with (primary) and without (muted), joined. */
export function dotPair(withRate: number | null, withoutRate: number | null, label: string): SafeHtml {
  const x = (v: number): string => n1(DOT_PAD + v * (DOT_WIDTH - 2 * DOT_PAD));
  const join = withRate === null || withoutRate === null ? "" : html`<line x1="${x(withoutRate)}" x2="${x(withRate)}" y1="8" y2="8"/>`;
  const dot = (v: number | null, cls: string): SafeHtml | string => (v === null ? "" : html`<circle class="${cls}" cx="${x(v)}" cy="8" r="4"/>`);
  return html`<svg class="dots" viewBox="0 0 ${DOT_WIDTH} 16" width="${DOT_WIDTH}" height="16" role="img" aria-label="${label}"><title>${label}</title><rect class="track" x="${DOT_PAD}" y="7" width="${DOT_WIDTH - 2 * DOT_PAD}" height="2"/>${join}${dot(withoutRate, "without")}${dot(withRate, "with")}</svg>`;
}

const MINUTE = 60_000;
const AXIS_STEPS = [15, 30, 60, 120, 180, 360].map((m) => m * MINUTE);
/** `HH:MM` UTC. */
const hhmm = (ms: number): string => new Date(ms).toISOString().slice(11, 16);
const MAX_AXIS_TICKS = 8;

export interface AxisTick {
  ms: number;
  /** `HH:MM` UTC. */
  label: string;
}

/** Round UTC times between start and end for an axis: every 15 minutes up to every 6 hours, at most 8. */
export function axisTicks(startMs: number, endMs: number): AxisTick[] {
  if (!(endMs > startMs)) return [];
  const step = AXIS_STEPS.find((s) => (endMs - startMs) / s <= MAX_AXIS_TICKS) ?? AXIS_STEPS.at(-1)!;
  const out: AxisTick[] = [];
  for (let t = Math.ceil(startMs / step) * step; t <= endMs && out.length < MAX_AXIS_TICKS + 1; t += step) {
    out.push({ ms: t, label: hhmm(t) });
  }
  return out;
}

export interface TimelineTick {
  ms: number;
  tone: Tone;
  href: string;
  title: string;
}

const TL_WIDTH = 1000;
const TL_PAD = 12;
const TL_TOP = 6;
const TICK_WIDTH = 2;
const TICK_HEIGHT = 28;
/** The gap between rows of ticks; with TICK_WIDTH it also sets TICK_MIN_GAP. */
const TICK_ROW_GAP = 1;
/** Ticks closer than this would touch or overlap: they go to another row. */
export const TICK_MIN_GAP = TICK_WIDTH + TICK_ROW_GAP;
export const TICK_MAX_ROWS = 3;
/** Round axis labels this close to an end would collide with the start or end time there. */
const EDGE_LABEL_ROOM = 60;

/**
 * A row for each x (in input order), 0 the row on the axis: the lowest row whose last tick is at least
 * `minGap` to the left; when every row is that close, the row whose last tick is furthest away.
 */
export function tickRows(xs: readonly number[], maxRows = TICK_MAX_ROWS, minGap = TICK_MIN_GAP): number[] {
  const lastX: number[] = [];
  const rows: number[] = xs.map(() => 0);
  const order = xs.map((x, i) => ({ x, i })).sort((a, b) => a.x - b.x);
  for (const { x, i } of order) {
    let row = lastX.findIndex((l) => x - l >= minGap);
    if (row === -1) row = lastX.length < maxRows ? lastX.length : lastX.indexOf(Math.min(...lastX));
    lastX[row] = x;
    rows[i] = row;
  }
  return rows;
}

/**
 * A horizontal strip over a run: one linked tick per decision, ending at its time, stacked in up to three rows
 * where ticks would overlap; an hour axis under it with the run's start and end times at its ends.
 */
export function timeline(ticks: readonly TimelineTick[], startMs: number, endMs: number): SafeHtml {
  const span = endMs - startMs;
  const x = (ms: number): number => TL_PAD + (span > 0 ? ((ms - startMs) / span) * (TL_WIDTH - 2 * TL_PAD) : (TL_WIDTH - 2 * TL_PAD) / 2);
  const rows = tickRows(ticks.map((t) => x(t.ms)));
  const pitch = TICK_HEIGHT + TICK_ROW_GAP;
  const base = TL_TOP + Math.max(1, ...rows.map((r) => r + 1)) * pitch - TICK_ROW_GAP;
  const labelY = base + 20;
  const nearEnd = (ax: number): boolean => span > 0 && (ax - TL_PAD < EDGE_LABEL_ROOM || TL_WIDTH - TL_PAD - ax < EDGE_LABEL_ROOM);
  const axis = axisTicks(startMs, endMs).map((a) => {
    const ax = n1(x(a.ms));
    const label = nearEnd(x(a.ms)) ? "" : html`<text class="axis" x="${ax}" y="${labelY}" text-anchor="middle">${a.label}</text>`;
    return html`<line class="grid" x1="${ax}" x2="${ax}" y1="${base}" y2="${base + 5}"/>${label}`;
  });
  const ends =
    span > 0
      ? html`<text class="axis edge" x="${TL_PAD}" y="${labelY}" text-anchor="start">${hhmm(startMs)}</text><text class="axis edge" x="${TL_WIDTH - TL_PAD}" y="${labelY}" text-anchor="end">${hhmm(endMs)}</text>`
      : "";
  const marks = ticks.map((t, i) => {
    const y = base - ((rows[i] ?? 0) + 1) * pitch + TICK_ROW_GAP;
    return html`<a href="${t.href}"><rect class="tick ${t.tone}" x="${n1(x(t.ms) - TICK_WIDTH)}" y="${y}" width="${TICK_WIDTH}" height="${TICK_HEIGHT}" rx="0.5"><title>${t.title}</title></rect></a>`;
  });
  return html`<svg class="tl" viewBox="0 0 ${TL_WIDTH} ${labelY + 6}" role="group" aria-label="Night timeline: ${ticks.length} decisions"><line class="base" x1="${TL_PAD}" x2="${TL_WIDTH - TL_PAD}" y1="${base}" y2="${base}"/>${axis}${ends}${marks}</svg>`;
}

/** Decisions with a gap after the last one of at least this long read as idle. */
const IDLE_MS = 15 * MINUTE;

/** When the decisions happened, such as `17 decisions between 19:41 and 20:15 UTC, then idle until 01:05`. */
export function timelineCaption(tickMs: readonly number[], endMs: number): string {
  if (tickMs.length === 0) return "";
  const first = Math.min(...tickMs);
  const last = Math.max(...tickMs);
  const when = tickMs.length === 1 ? `1 decision at ${hhmm(first)} UTC` : `${tickMs.length} decisions between ${hhmm(first)} and ${hhmm(last)} UTC`;
  return endMs - last >= IDLE_MS ? `${when}, then idle until ${hhmm(endMs)}` : when;
}

/** The attempt steps in order, with their short labels. */
export const STEP_FLOW: readonly { name: string; label: string }[] = [
  { name: "claimed", label: "claimed" },
  { name: "worktree", label: "worktree" },
  { name: "fixed", label: "fixed" },
  { name: "local_checks", label: "checks" },
  { name: "pushed", label: "pushed" },
  { name: "pr_opened", label: "PR" },
  { name: "sonar_checked", label: "Sonar" },
  { name: "verdict", label: "verdict" },
];

export type StepState = "done" | "fail" | "current" | "todo" | "skip";

export interface StepMark {
  name: string;
  label: string;
  state: StepState;
  /** Shown after the label, such as the step's duration. */
  note?: string;
  title?: string;
}

const STATE_WORDS: Readonly<Record<StepState, string>> = { done: "done", fail: "failed", current: "current", todo: "not reached", skip: "skipped" };

export function stepper(marks: readonly StepMark[], id?: string): SafeHtml {
  return html`<ol class="stepper"${attr("id", id)}>${marks.map(
    (m) =>
      html`<li class="${m.state}" data-step="${m.name}"${attr("aria-current", m.state === "current" ? "step" : null)}${attr("title", m.title)}><span class="mark"></span>${m.label}<span class="sr"> (${STATE_WORDS[m.state]})</span>${
        m.note === undefined ? "" : html`<span class="t">${m.note}</span>`
      }</li>`,
  )}</ol>`;
}

/** Steps of the live item: done up to the current step (the memory sub-step counts as fixed), nothing after it. */
export function liveSteps(current: string | null): StepMark[] {
  const at = STEP_FLOW.findIndex((s) => s.name === (current === "memory" ? "fixed" : current));
  return STEP_FLOW.map((s, i) => {
    let state: StepState = "todo";
    if (at >= 0 && i < at) state = "done";
    else if (i === at) state = "current";
    return { ...s, state };
  });
}

/** How a recorded step went. */
export function stepState(s: Pick<StepView, "status" | "summary">): StepState {
  if (s.status === "running") return "current";
  if (s.status === "skipped") return "skip";
  if (s.status === "interrupted" || /^(failed|REJECT)/.test(s.summary)) return "fail";
  return "done";
}

/** Seconds as `4.2s` under a minute, else as a duration. */
export const seconds = (s: number | null): string | undefined => (s === null ? undefined : s < 60 ? `${s.toFixed(1)}s` : duration(s * 1000));

/** The steps of one attempt in order, with how each went and how long it took; missing ones not reached. */
export function attemptSteps(steps: readonly StepView[]): StepMark[] {
  return STEP_FLOW.map((f) => {
    const s = steps.find((x) => x.step === f.name);
    return s === undefined ? { ...f, state: "todo" } : { ...f, state: stepState(s), note: seconds(s.seconds), title: s.summary };
  });
}

/** A legend of tones with their words; each swatch is drawn like the charts draw the tone. */
export const legend = (entries: readonly [Tone, string][]): SafeHtml =>
  html`<div class="legend">${entries.map(
    ([tone, text]) =>
      html`<span><svg class="sw" viewBox="0 0 10 10" width="10" height="10" aria-hidden="true" focusable="false"><rect class="${tone}" x="0.5" y="0.5" width="9" height="9" rx="2"/></svg>${text}</span>`,
  )}</div>`;

/** A count in a short form: `950`, `1.2k`, `113k`, `4.5M`. */
export function compact(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return "n/a";
  const abs = Math.abs(n);
  const short = (v: number, unit: string): string => `${v < 10 ? v.toFixed(1).replace(/\.0$/, "") : Math.round(v)}${unit}`;
  if (abs >= 999_500) return short(n / 1_000_000, "M");
  if (abs >= 1000) return short(n / 1000, "k");
  return String(Math.round(n));
}

/** Dollars with four decimals under a dollar (`$0.0044`), else two (`$12.30`). */
export function usd(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "n/a";
  return `$${v.toFixed(Math.abs(v) < 1 ? 4 : 2)}`;
}

/** The middle value (the mean of the two middle ones for an even count), or null for none. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? (s[m] ?? null) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
}

const STRIP_WIDTH = 200;
const STRIP_PAD = 6;

/** Values as dots on one line from 0 to `max`, in the tone's look, with the median as a dark mark. */
export function dotStrip(values: readonly number[], max: number, tone: Tone, label: string): SafeHtml {
  const x = (v: number): string => n1(STRIP_PAD + (max <= 0 ? 0 : Math.min(1, Math.max(0, v / max))) * (STRIP_WIDTH - 2 * STRIP_PAD));
  const mid = median(values);
  const dots = values.map((v) => html`<circle class="${tone}" cx="${x(v)}" cy="8" r="3.5"/>`);
  const mark = mid === null ? "" : html`<rect class="med" x="${x(mid)}" y="1" width="1.5" height="14" transform="translate(-0.75 0)"/>`;
  return html`<svg class="dots strip" viewBox="0 0 ${STRIP_WIDTH} 16" width="${STRIP_WIDTH}" height="16" role="img" aria-label="${label}"><title>${label}</title><rect class="track" x="${STRIP_PAD}" y="7" width="${STRIP_WIDTH - 2 * STRIP_PAD}" height="2"/>${dots}${mark}</svg>`;
}

/** Grey placeholder lines while something loads. */
export const skeleton = (): SafeHtml => html`<span class="skel w80"></span><span class="skel w60"></span><span class="skel w40"></span>`;
