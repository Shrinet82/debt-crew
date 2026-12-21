/** Date ranges of the dashboard: IST dates, inclusive; a run belongs to the IST date it started on. */

export interface DateRange {
  /** First IST date (YYYY-MM-DD), or null for no lower bound. */
  from: string | null;
  /** Last IST date (YYYY-MM-DD), or null for no upper bound. */
  to: string | null;
}

export const ALL_RANGE: DateRange = { from: null, to: null };

const IST_OFFSET_MS = 5.5 * 3_600_000;
const DAY_MS = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The IST calendar date of an ISO time, or "" when the time is not valid. */
export function istDate(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? "" : new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** True for a real calendar date written YYYY-MM-DD. */
export function isDateText(text: string): boolean {
  if (!DATE.test(text)) return false;
  const d = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text;
}

/** The date `days` after (or before, when negative) a YYYY-MM-DD date. */
export const addDays = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** "18 Dec" for 2026-12-18. */
export const dayLabel = (date: string): string => `${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1] ?? ""}`;

export const isAll = (r: DateRange): boolean => r.from === null && r.to === null;

/** True when the run start time falls on an IST date inside the range. */
export function inRange(startedUtc: string, range: DateRange | undefined): boolean {
  if (range === undefined || isAll(range)) return true;
  const day = istDate(startedUtc);
  if (day === "") return false;
  return (range.from === null || day >= range.from) && (range.to === null || day <= range.to);
}

export interface ParsedRange {
  range: DateRange;
  /** Why the range was refused (then `range` is All), else null. */
  error: string | null;
}

function dateParam(q: URLSearchParams, name: "from" | "to"): string | null | { error: string } {
  const raw = q.get(name);
  if (raw === null || raw.trim() === "") return null;
  const text = raw.trim();
  return isDateText(text) ? text : { error: `${name} must be a date written YYYY-MM-DD` };
}

/** The range of `?from=&to=`; an invalid one gives All and the reason. */
export function parseRange(q: URLSearchParams): ParsedRange {
  const from = dateParam(q, "from");
  const to = dateParam(q, "to");
  if (typeof from === "object" && from !== null) return { range: ALL_RANGE, error: from.error };
  if (typeof to === "object" && to !== null) return { range: ALL_RANGE, error: to.error };
  if (from !== null && to !== null && from > to) return { range: ALL_RANGE, error: "from is after to" };
  return { range: { from, to }, error: null };
}

/** `from=..&to=..` of a range, or "" for All. */
export function rangeQuery(range: DateRange): string {
  const parts = [range.from === null ? "" : `from=${range.from}`, range.to === null ? "" : `to=${range.to}`].filter((p) => p !== "");
  return parts.join("&");
}

/** The range in words: "18 Dec → 21 Dec", or "18 Dec" for one day. */
export function rangeLabel(range: DateRange): string {
  if (range.from !== null && range.from === range.to) return dayLabel(range.from);
  return `${range.from === null ? "start" : dayLabel(range.from)} → ${range.to === null ? "now" : dayLabel(range.to)}`;
}

/** "No runs between 18 Dec and 19 Dec." */
export function emptyRangeText(range: DateRange): string {
  if (range.from !== null && range.from === range.to) return `No runs on ${dayLabel(range.from)}.`;
  return `No runs between ${range.from === null ? "the start" : dayLabel(range.from)} and ${range.to === null ? "now" : dayLabel(range.to)}.`;
}

export interface RangePreset {
  key: "last-night" | "week" | "month" | "all";
  label: string;
  range: DateRange;
}

/** The presets for the IST date `today`; "Last night" is the IST date of the latest night run, else yesterday. */
export function presets(today: string, latestNightStartUtc: string | null): RangePreset[] {
  const night = latestNightStartUtc === null ? "" : istDate(latestNightStartUtc);
  const last = night === "" ? addDays(today, -1) : night;
  return [
    { key: "last-night", label: "Last night", range: { from: last, to: last } },
    { key: "week", label: "Last 7 days", range: { from: addDays(today, -6), to: today } },
    { key: "month", label: "Last 30 days", range: { from: addDays(today, -29), to: today } },
    { key: "all", label: "All", range: ALL_RANGE },
  ];
}

const same = (a: DateRange, b: DateRange): boolean => a.from === b.from && a.to === b.to;

/** The key of the preset the range equals, "custom" for another range. */
export function activePreset(range: DateRange, list: readonly RangePreset[]): RangePreset["key"] | "custom" {
  return list.find((p) => same(p.range, range))?.key ?? "custom";
}

export interface RangeInfo {
  /** The page path the links stay on. */
  path: string;
  presets: { key: RangePreset["key"]; label: string; href: string; active: boolean }[];
  custom: boolean;
  from: string;
  to: string;
  /** The chip text, or null for All. */
  chip: string | null;
  clearHref: string;
  /** Why the range in the URL was ignored. */
  note: string | null;
}

/** The link to `path` with the other query parameters kept and the range replaced. */
export function withRange(path: string, q: URLSearchParams, range: DateRange): string {
  const keep = new URLSearchParams(q);
  keep.delete("from");
  keep.delete("to");
  const rest = keep.toString();
  const r = rangeQuery(range);
  const qs = [rest, r].filter((p) => p !== "").join("&");
  return qs === "" ? path : `${path}?${qs}`;
}

export function rangeInfo(path: string, q: URLSearchParams, parsed: ParsedRange, list: readonly RangePreset[]): RangeInfo {
  const active = activePreset(parsed.range, list);
  return {
    path,
    presets: list.map((p) => ({ key: p.key, label: p.label, href: withRange(path, q, p.range), active: p.key === active })),
    custom: active === "custom",
    from: parsed.range.from ?? "",
    to: parsed.range.to ?? "",
    chip: isAll(parsed.range) ? null : rangeLabel(parsed.range),
    clearHref: withRange(path, q, ALL_RANGE),
    note: parsed.error === null ? null : `${parsed.error}; showing all runs`,
  };
}
