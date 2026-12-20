import type { StepView } from "./data.js";
import { attr, html, segmentTotal, type SafeHtml, type Segment, type Tone } from "./html.js";

/** Text cut in the middle to at most `max` characters, keeping more of the end (the file name). */
export function middle(text: string, max = 40): string {
  if (text.length <= max) return text;
  const head = Math.floor((max - 1) / 3);
  return `${text.slice(0, head)}…${text.slice(text.length - (max - 1 - head))}`;
}

/** A path in mono, cut in the middle, with the whole path as a tooltip. */
export const pathText = (path: string, max = 40): SafeHtml => html`<span class="mono trunc" title="${path}">${middle(path, max)}</span>`;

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
    out.push({ ms: t, label: new Date(t).toISOString().slice(11, 16) });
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
const TL_BASE = 34;

/** A horizontal strip over a run: one linked tick per decision at its time, an hour axis under it. */
export function timeline(ticks: readonly TimelineTick[], startMs: number, endMs: number): SafeHtml {
  const span = endMs - startMs;
  const x = (ms: number): number => TL_PAD + (span > 0 ? ((ms - startMs) / span) * (TL_WIDTH - 2 * TL_PAD) : (TL_WIDTH - 2 * TL_PAD) / 2);
  const labelX = (ms: number): string => n1(Math.min(TL_WIDTH - 24, Math.max(24, x(ms))));
  const axis = axisTicks(startMs, endMs).map(
    (a) => html`<line class="grid" x1="${n1(x(a.ms))}" x2="${n1(x(a.ms))}" y1="${TL_BASE}" y2="${TL_BASE + 5}"/><text class="axis" x="${labelX(a.ms)}" y="54" text-anchor="middle">${a.label}</text>`,
  );
  const marks = ticks.map(
    (t) => html`<a href="${t.href}"><rect class="tick ${t.tone}" x="${n1(x(t.ms) - 2)}" y="8" width="4" height="26" rx="1"><title>${t.title}</title></rect></a>`,
  );
  return html`<svg class="tl" viewBox="0 0 ${TL_WIDTH} 60" role="group" aria-label="Night timeline: ${ticks.length} decisions"><line class="base" x1="${TL_PAD}" x2="${TL_WIDTH - TL_PAD}" y1="${TL_BASE}" y2="${TL_BASE}"/>${axis}${marks}</svg>`;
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

/** A legend of tones with their words. */
export const legend = (entries: readonly [Tone, string][]): SafeHtml =>
  html`<div class="legend">${entries.map(([tone, text]) => html`<span><i class="${tone}"></i>${text}</span>`)}</div>`;

/** Grey placeholder lines while something loads. */
export const skeleton = (): SafeHtml => html`<span class="skel w80"></span><span class="skel w60"></span><span class="skel w40"></span>`;
