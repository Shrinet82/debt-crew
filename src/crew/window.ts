import type { RunKind } from "../ledger/db.js";

const IST_OFFSET_MS = 330 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const NOON_HOUR = 12;
const ATTEMPT_MARGIN_SECONDS = 300;

export interface RunWindow {
  start: Date | null;
  drainBy: Date | null;
  attemptCutoff: Date | null;
}

export interface WindowOptions {
  start: string;
  drainBy: string;
  timeoutSeconds: number;
  sonarTimeoutMinutes: number;
  until?: string;
}

export function parseHhmm(value: string): { hours: number; minutes: number } {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) throw new Error(`invalid time "${value}", expected HH:MM`);
  return { hours: Number(match[1]), minutes: Number(match[2]) };
}

function istDayStart(now: Date): number {
  const shifted = now.getTime() + IST_OFFSET_MS;
  return Math.floor(shifted / DAY_MS) * DAY_MS - IST_OFFSET_MS;
}

function istInstant(dayStartUtcMs: number, hhmm: string, dayOffset = 0): Date {
  const { hours, minutes } = parseHhmm(hhmm);
  return new Date(dayStartUtcMs + dayOffset * DAY_MS + (hours * 60 + minutes) * 60_000);
}

function dayStartOfRunDate(now: Date): number {
  const today = istDayStart(now);
  const istHour = Math.floor((now.getTime() - today) / 3_600_000);
  return istHour < NOON_HOUR ? today - DAY_MS : today;
}

export function runDateOf(now: Date): string {
  return new Date(dayStartOfRunDate(now) + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function attemptCutoffOf(drainBy: Date, options: WindowOptions): Date {
  const seconds = options.timeoutSeconds + options.sonarTimeoutMinutes * 60 + ATTEMPT_MARGIN_SECONDS;
  return new Date(drainBy.getTime() - seconds * 1000);
}

export function windowFor(kind: RunKind, now: Date, options: WindowOptions): RunWindow {
  if (kind === "demo") return { start: null, drainBy: null, attemptCutoff: null };
  if (kind === "night") {
    const day = dayStartOfRunDate(now);
    const start = istInstant(day, options.start);
    const drainBy = istInstant(day, options.drainBy, 1);
    return { start, drainBy, attemptCutoff: attemptCutoffOf(drainBy, options) };
  }
  if (options.until === undefined) throw new Error(`--until HH:MM is required for ${kind}- runs`);
  const today = istDayStart(now);
  let drainBy = istInstant(today, options.until);
  if (drainBy.getTime() <= now.getTime()) drainBy = istInstant(today, options.until, 1);
  return { start: now, drainBy, attemptCutoff: attemptCutoffOf(drainBy, options) };
}

export function canStartAttempt(window: RunWindow, now: Date): boolean {
  if (window.start !== null && now.getTime() < window.start.getTime()) return false;
  return window.attemptCutoff === null || now.getTime() < window.attemptCutoff.getTime();
}
