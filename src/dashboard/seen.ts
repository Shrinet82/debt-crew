/**
 * "Not seen yet": a small state file beside the ledger, `<dataDir>/dashboard-state.json`, written atomically
 * (temp file, rename) with mode 0600. It never touches the ledger. A run is seen once its page is opened.
 */
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Ledger } from "../ledger/db.js";
import { listRuns } from "./data.js";
import { istDate } from "./range.js";

export const STATE_FILE = "dashboard-state.json";

export interface DashboardState {
  seenRuns: Record<string, string>;
  lastVisit: string | null;
}

export interface UnseenRun {
  runId: string;
  startedUtc: string;
  endedUtc: string;
  /** The IST date of the night the run started in. */
  night: string;
}

export interface Unseen {
  count: number;
  /** Finished live runs not opened yet, oldest first. */
  runs: UnseenRun[];
  lastVisit: string | null;
}

const emptyState = (): DashboardState => ({ seenRuns: {}, lastVisit: null });

/** The state a file's text holds, or null when it is not a valid state. */
export function parseState(text: string): DashboardState | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const seen = o.seenRuns;
  if (typeof seen !== "object" || seen === null || Array.isArray(seen)) return null;
  if (o.lastVisit !== null && o.lastVisit !== undefined && typeof o.lastVisit !== "string") return null;
  const seenRuns: Record<string, string> = {};
  for (const [id, at] of Object.entries(seen)) {
    if (typeof at !== "string") return null;
    seenRuns[id] = at;
  }
  return { seenRuns, lastVisit: typeof o.lastVisit === "string" ? o.lastVisit : null };
}

/** The state of the data directory; empty when the file is missing or corrupt. Never writes. */
export function readState(dataDir: string): DashboardState {
  let text: string;
  try {
    text = readFileSync(join(dataDir, STATE_FILE), "utf8");
  } catch {
    return emptyState();
  }
  return parseState(text) ?? emptyState();
}

/** Writes the state through a temp file and a rename, mode 0600. */
export function writeState(dataDir: string, state: DashboardState): void {
  const path = join(dataDir, STATE_FILE);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

/** Records a visit now, and the runs opened (first time only). */
export function recordVisit(dataDir: string, runIds: readonly string[], nowIso: string): void {
  const state = readState(dataDir);
  for (const id of runIds) if (state.seenRuns[id] === undefined) state.seenRuns[id] = nowIso;
  state.lastVisit = nowIso;
  writeState(dataDir, state);
}

/** Finished live runs the user has not opened yet, oldest first; none without a data directory. */
export function buildUnseen(ledger: Ledger, dataDir: string | null | undefined): Unseen {
  if (!dataDir) return { count: 0, runs: [], lastVisit: null };
  const state = readState(dataDir);
  const runs = listRuns(ledger)
    .filter((r) => r.group === "live" && r.endedUtc !== null && state.seenRuns[r.runId] === undefined)
    .reverse()
    .map((r) => ({ runId: r.runId, startedUtc: r.startedUtc, endedUtc: r.endedUtc ?? r.startedUtc, night: istDate(r.startedUtc) }));
  return { count: runs.length, runs, lastVisit: state.lastVisit };
}
