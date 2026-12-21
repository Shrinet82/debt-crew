import { readFileSync } from "node:fs";
import { posix } from "node:path";
import Database from "better-sqlite3";
import { benchRunId, readBenchKind, REPAIR_KIND } from "../bench/bench.js";
import { buildRepairReport, type RateLine } from "../bench/repair-report.js";
import { buildCheckpoint } from "../bench/report.js";
import {
  attemptResultsByItem,
  getItem,
  getLessonsByIds,
  getStep,
  listRunActivity,
  listSteps,
  closedInRun,
  listWorkedItems,
  type AttemptResult,
  type Json,
  type Ledger,
  type RunActivity,
  type StepRow,
  type WorkedItem,
} from "../ledger/db.js";
import type { BenchVerdict, Interval } from "../memory/bench-stats.js";
import { KEEP, REASONS } from "../reasons.js";
import { DOWN_AFTER_MS } from "../report/facts.js";
import { inRange, isAll, type DateRange } from "./range.js";

/** Live runs only (kind night), or live and bench runs (kind test). */
export type Scope = "live" | "all";

const SCOPE_KINDS: Readonly<Record<Scope, readonly string[]>> = { live: ["night"], all: ["night", "test"] };
const BENCH_PREFIX = "test-bench-";
const MAX_DETAIL = 300;
export const RECENT_EVENTS = 50;

/**
 * Opens the ledger read-only for a reader beside a running crew: no schema, no migration, no writes.
 * The file must already exist.
 */
export function openReadOnlyLedger(path: string, now: () => string = () => new Date().toISOString()): Ledger {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  db.pragma("busy_timeout = 5000");
  return { db, now };
}

/** `target.repo` of a config file as owner/name, or null when the file, the field or the JSON is missing. */
export function readTargetRepo(path: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
  const repo = asRecord(asRecord(parsed).target).repo;
  return typeof repo === "string" && /^[^/\s]+\/[^/\s]+$/.test(repo) ? repo : null;
}

export const prUrl = (repo: string | null, prNumber: number): string | null =>
  repo === null ? null : `https://github.com/${repo}/pull/${prNumber}`;

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

const asNum = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const asStr = (v: unknown): string | null => (typeof v === "string" ? v : null);
export const rate = (part: number, whole: number): number | null => (whole === 0 ? null : part / whole);

export function shorten(text: string, max = MAX_DETAIL): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * One item in one run with its first-try and final (last attempt in that run) result.
 * `attempts` is 0 for an item with no outcome in the run yet.
 */
export interface ItemResult {
  id: string;
  /** The run that worked the item: in a run's view that run, overall the run of its final attempt. */
  runId: string;
  kind: string;
  ruleKey: string;
  file: string;
  benchOf: string | null;
  /** The rejected item this one is a fresh retry of. */
  retryOf: string | null;
  attempts: number;
  verdict: string | null;
  reasonCode: string | null;
  firstVerdict: string | null;
  linesChanged: number | null;
  prNumber: number | null;
}

type ItemFilter = { kinds: readonly string[] } | { runId: string };

interface ItemMeta {
  id: string;
  scoutRunId: string;
  ruleKey: string;
  file: string;
  benchOf: string | null;
  retryOf: string | null;
}

/** What item results are built from, read once. */
interface ResultSources {
  /** Every item, in insertion order. */
  items: ItemMeta[];
  /** Outcomes of attempts 1 and up per item, each with the run that worked it. */
  attempts: Map<string, AttemptResult[]>;
  /** (item, run) pairs where the run worked the item, first touched first. */
  worked: WorkedItem[];
  kinds: Map<string, string>;
}

function loadSources(ledger: Ledger): ResultSources {
  const items = ledger.db
    .prepare("SELECT id, run_id AS scoutRunId, rule_key AS ruleKey, file, bench_of AS benchOf, retry_of AS retryOf FROM items ORDER BY rowid")
    .all() as ItemMeta[];
  const runs = ledger.db.prepare("SELECT run_id AS runId, kind FROM runs").all() as { runId: string; kind: string }[];
  return {
    items,
    attempts: attemptResultsByItem(ledger),
    worked: listWorkedItems(ledger),
    kinds: new Map(runs.map((r) => [r.runId, r.kind])),
  };
}

/** The item judged by `last`; its PR is the latest one up to that attempt, its first try is attempt 1. */
function toItemResult(item: ItemMeta, runId: string, kind: string, all: readonly AttemptResult[], last: AttemptResult | undefined): ItemResult {
  const pr = last === undefined ? undefined : all.findLast((a) => a.attempt <= last.attempt && a.prNumber !== null);
  return {
    id: item.id,
    runId,
    kind,
    ruleKey: item.ruleKey,
    file: item.file,
    benchOf: item.benchOf,
    retryOf: item.retryOf,
    attempts: last?.attempt ?? 0,
    verdict: last?.verdict ?? null,
    reasonCode: last?.reasonCode ?? null,
    firstVerdict: all.find((a) => a.attempt === 1)?.verdict ?? null,
    linesChanged: last?.linesChanged ?? null,
    prNumber: pr?.prNumber ?? null,
  };
}

/**
 * Items per run, judged by their last attempt with an outcome in that run: first the items each run
 * worked on (first touched first), then the items it scouted that no run has worked on yet.
 * An item worked in two runs appears in both. Only `runId`'s items when given.
 */
function runResults(src: ResultSources, runId?: string): ItemResult[] {
  const byId = new Map(src.items.map((i) => [i.id, i]));
  const touched = new Set(src.worked.map((w) => w.itemId));
  const pairs = [
    ...src.worked,
    ...src.items.filter((i) => !touched.has(i.id)).map((i) => ({ itemId: i.id, runId: i.scoutRunId })),
  ].filter((p) => runId === undefined || p.runId === runId);
  return pairs.flatMap((p) => {
    const item = byId.get(p.itemId);
    const kind = src.kinds.get(p.runId);
    if (!item || kind === undefined) return [];
    const all = src.attempts.get(p.itemId) ?? [];
    return [toItemResult(item, p.runId, kind, all, all.findLast((a) => a.runId === p.runId))];
  });
}

/**
 * Each item once, judged by its final attempt overall and placed in the run of that attempt
 * (an item not tried yet: the run that last took it up, else its scout run); only runs of `kinds`.
 */
function overallResults(src: ResultSources, kinds: readonly string[]): ItemResult[] {
  const latestRun = new Map(src.worked.map((w) => [w.itemId, w.runId]));
  return src.items.flatMap((item) => {
    const all = src.attempts.get(item.id) ?? [];
    const last = all.at(-1);
    const runId = last?.runId ?? latestRun.get(item.id) ?? item.scoutRunId;
    const kind = src.kinds.get(runId);
    return kind !== undefined && kinds.includes(kind) ? [toItemResult(item, runId, kind, all, last)] : [];
  });
}

/**
 * Item results attributed by work, not by the scout run. By kinds: each item once, by its final attempt.
 * By run: the items that run worked on, by their last attempt in it. Attempt 0 (closeout) never counts.
 */
export function listItemResults(ledger: Ledger, filter: ItemFilter, range?: DateRange): ItemResult[] {
  const src = loadSources(ledger);
  if (!("kinds" in filter)) return runResults(src, filter.runId);
  const ids = runIdsInRange(ledger, range);
  return overallResults(src, filter.kinds).filter((r) => ids === null || ids.has(r.runId));
}

export const isTried = (r: ItemResult): boolean => r.attempts > 0;
export const isKept = (r: ItemResult): boolean => r.verdict === KEEP;

export interface Tally {
  tried: number;
  kept: number;
  rejected: number;
  /** Items kept on attempt 1. */
  firstTryKept: number;
  /** Items that went past attempt 1. */
  neededRepair: number;
  /** Items kept on a repair attempt. */
  repairedKept: number;
  firstTryKeptRate: number | null;
  finalKeptRate: number | null;
}

export function tally(results: readonly ItemResult[]): Tally {
  const tried = results.filter(isTried);
  const kept = tried.filter(isKept).length;
  const firstTryKept = tried.filter((r) => r.firstVerdict === KEEP).length;
  return {
    tried: tried.length,
    kept,
    rejected: tried.length - kept,
    firstTryKept,
    neededRepair: tried.filter((r) => r.attempts > 1).length,
    repairedKept: tried.filter((r) => isKept(r) && r.attempts > 1).length,
    firstTryKeptRate: rate(firstTryKept, tried.length),
    finalKeptRate: rate(kept, tried.length),
  };
}

export interface ReasonRow {
  code: string;
  sentence: string;
  count: number;
}

const sentenceOf = (code: string): string =>
  (REASONS as Record<string, { sentence: string }>)[code]?.sentence ?? "No reason was recorded.";

/** Final reasons of the tried items that were not kept, most frequent first. */
export function rejectionReasons(results: readonly ItemResult[]): ReasonRow[] {
  const counts = new Map<string, number>();
  for (const r of results.filter((x) => isTried(x) && !isKept(x))) {
    const code = r.reasonCode ?? "UNKNOWN";
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  return [...counts]
    .map(([code, count]) => ({ code, sentence: sentenceOf(code), count }))
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
}

export interface KeptFix {
  itemId: string;
  runId: string;
  ruleKey: string;
  file: string;
  attempts: number;
  prNumber: number | null;
  prUrl: string | null;
}

export function keptFixes(results: readonly ItemResult[], repo: string | null): KeptFix[] {
  return results.filter(isKept).map((r) => ({
    itemId: r.id,
    runId: r.runId,
    ruleKey: r.ruleKey,
    file: r.file,
    attempts: r.attempts,
    prNumber: r.prNumber,
    prUrl: r.prNumber === null ? null : prUrl(repo, r.prNumber),
  }));
}

interface RawRun {
  runId: string;
  kind: string;
  startedUtc: string;
  endedUtc: string | null;
}

function readRuns(ledger: Ledger, runId?: string): RawRun[] {
  const sql = `SELECT run_id AS runId, kind, started_utc AS startedUtc, ended_utc AS endedUtc FROM runs
    ${runId === undefined ? "" : "WHERE run_id = ?"} ORDER BY started_utc DESC, rowid DESC`;
  return ledger.db.prepare(sql).all(...(runId === undefined ? [] : [runId])) as RawRun[];
}

/** The ids of the runs that started in the range, or null for no limit. */
export function runIdsInRange(ledger: Ledger, range: DateRange | undefined): Set<string> | null {
  if (range === undefined || isAll(range)) return null;
  return new Set(readRuns(ledger).filter((r) => inRange(r.startedUtc, range)).map((r) => r.runId));
}

export const runExists = (ledger: Ledger, runId: string): boolean => readRuns(ledger, runId).length > 0;

export interface RunRow {
  runId: string;
  kind: string;
  /** "live" for night runs, "bench" for test runs, else "other". */
  group: "live" | "bench" | "other";
  startedUtc: string;
  /** `ended_utc`, else the time the run's last process exited; null while it may still be going. */
  endedUtc: string | null;
  lastEventUtc: string | null;
  tried: number;
  kept: number;
  rejected: number;
  /** Items that needed a repair attempt. */
  repaired: number;
  /** Items whose final attempt is KEEP after more than one attempt. */
  keptAfterRepair: number;
}

export const groupOfKind = (kind: string): RunRow["group"] =>
  kind === "night" ? "live" : kind === "test" ? "bench" : "other";

function toRunRow(run: RawRun, activity: RunActivity | undefined, results: readonly ItemResult[]): RunRow {
  const t = tally(results);
  return {
    runId: run.runId,
    kind: run.kind,
    group: groupOfKind(run.kind),
    startedUtc: run.startedUtc,
    endedUtc: run.endedUtc ?? activity?.exitUtc ?? null,
    lastEventUtc: activity?.lastEventUtc ?? null,
    tried: t.tried,
    kept: t.kept,
    rejected: t.rejected,
    repaired: t.neededRepair,
    keptAfterRepair: t.repairedKept,
  };
}

function groupBy<T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const list = out.get(key);
    if (list) list.push(row);
    else out.set(key, [row]);
  }
  return out;
}

/** Every run (those that started in `range` when given), newest first. */
export function listRuns(ledger: Ledger, range?: DateRange): RunRow[] {
  const activity = listRunActivity(ledger);
  const byRun = groupBy(runResults(loadSources(ledger)), (r) => r.runId);
  return readRuns(ledger)
    .filter((r) => inRange(r.startedUtc, range))
    .map((run) => toRunRow(run, activity.get(run.runId), byRun.get(run.runId) ?? []));
}

export interface RunDetail {
  run: RunRow;
  /** The items the run worked, then the live items it scouted and never worked; bench copies it did not work are left out. */
  items: (ItemResult & { prUrl: string | null })[];
  /** Live items the run scouted but never worked (also the tail of `items`). */
  scouted: ClosedOutItem[];
  /** Items the run only closed out (attempt 0), never worked. */
  closedOut: ClosedOutItem[];
}

export interface ClosedOutItem {
  id: string;
  ruleKey: string;
  file: string;
  benchOf: string | null;
}

const asClosedOut = (i: { id: string; ruleKey: string; file: string; benchOf: string | null }): ClosedOutItem => ({ id: i.id, ruleKey: i.ruleKey, file: i.file, benchOf: i.benchOf });

function closedOutItems(ledger: Ledger, runId: string, listed: readonly { id: string }[]): ClosedOutItem[] {
  const skip = new Set(listed.map((w) => w.id));
  const byId = new Map(loadSources(ledger).items.map((i) => [i.id, i]));
  return closedInRun(ledger, runId).flatMap((id) => {
    const item = byId.get(id);
    return skip.has(id) || item === undefined ? [] : [{ id, ruleKey: item.ruleKey, file: item.file, benchOf: item.benchOf }];
  });
}

export function getRunDetail(ledger: Ledger, runId: string, repo: string | null): RunDetail | null {
  const run = readRuns(ledger, runId)[0];
  if (!run) return null;
  const all = listItemResults(ledger, { runId });
  const worked = all.filter(isTried);
  const scouted = all.filter((r) => !isTried(r) && r.benchOf === null);
  const items = [...worked, ...scouted];
  return {
    run: toRunRow(run, listRunActivity(ledger, runId).get(runId), items),
    items: items.map((r) => ({ ...r, prUrl: r.prNumber === null ? null : prUrl(repo, r.prNumber) })),
    scouted: scouted.map(asClosedOut),
    closedOut: closedOutItems(ledger, runId, items),
  };
}

export interface ItemTiming {
  /** When the first step of the item's attempts up to its last one in the run started. */
  startedUtc: string | null;
  /** When its last attempt in the run was decided (its outcome written); null when not decided. */
  decidedUtc: string | null;
}

/** Start and decision times of a run's items (`RunDetail.items`), by item id. */
export function itemTimings(ledger: Ledger, items: readonly { id: string; attempts: number }[]): Map<string, ItemTiming> {
  const started = ledger.db.prepare("SELECT MIN(first_started_utc) AS t FROM steps WHERE item_id = ? AND attempt BETWEEN 1 AND ?");
  const decided = ledger.db.prepare("SELECT created_utc AS t FROM outcomes WHERE item_id = ? AND attempt = ?");
  const at = (row: unknown): string | null => (row as { t: string | null } | undefined)?.t ?? null;
  return new Map(
    items.map((i) => [
      i.id,
      { startedUtc: at(started.get(i.id, Math.max(i.attempts, 1))), decidedUtc: i.attempts === 0 ? null : at(decided.get(i.id, i.attempts)) },
    ]),
  );
}

/** Token use and estimated cost of model calls; a missing field counts as 0. */
export interface UsageTotals {
  calls: number;
  inputTokens: number;
  /** The part of `inputTokens` read from the prompt cache. */
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  /** A local estimate in US dollars, not a bill. */
  costUsd: number;
  /** The part of the estimate a subscription covers. */
  subscriptionCoveredUsd: number;
}

export const EMPTY_USAGE: Readonly<UsageTotals> = {
  calls: 0,
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  costUsd: 0,
  subscriptionCoveredUsd: 0,
};

export function addUsage(a: UsageTotals, b: UsageTotals): UsageTotals {
  return {
    calls: a.calls + b.calls,
    inputTokens: a.inputTokens + b.inputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    reasoningTokens: a.reasoningTokens + b.reasoningTokens,
    costUsd: a.costUsd + b.costUsd,
    subscriptionCoveredUsd: a.subscriptionCoveredUsd + b.subscriptionCoveredUsd,
  };
}

/** Input plus output tokens. */
export const tokensOf = (u: UsageTotals): number => u.inputTokens + u.outputTokens;

/** One fixer launch from a `model_usage` event, with the model and billing of its first priced provider. */
export interface ModelUsage extends UsageTotals {
  model: string | null;
  provider: string | null;
  billing: string | null;
}

const MICROS = 1_000_000;
const num0 = (v: unknown): number => asNum(v) ?? 0;

/**
 * The usage in a `model_usage` event detail (`turn` and `pricing_status`), read defensively. Billing is the
 * provider's `billing`, else "subscription" when a subscription covers part of the estimate.
 */
export function parseModelUsage(detail: unknown): ModelUsage {
  const d = asRecord(detail);
  const turn = asRecord(d.turn);
  const pricing = asRecord(Array.isArray(d.pricing_status) ? d.pricing_status[0] : undefined);
  const covered = num0(turn.subscription_covered_usd_micros) / MICROS;
  return {
    calls: 1,
    inputTokens: num0(turn.input_tokens),
    cachedInputTokens: num0(turn.cached_input_tokens),
    outputTokens: num0(turn.output_tokens),
    reasoningTokens: num0(turn.reasoning_output_tokens),
    costUsd: num0(turn.estimated_usd_micros) / MICROS,
    subscriptionCoveredUsd: covered,
    model: asStr(pricing.model),
    provider: asStr(pricing.provider),
    billing: asStr(pricing.billing) ?? (covered > 0 ? "subscription" : null),
  };
}

const parseJson = (text: string | null): unknown => {
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
};

/** Per-item numbers of one run's item list. */
export interface ItemMetrics {
  /** From the item's first step start (not before the run started) to its last decision in the run. */
  timeToFixMs: number | null;
  /** The fixer's `model_usage` in that run. */
  usage: UsageTotals;
  /** Input plus output tokens. */
  tokens: number;
  /** Of the final attempt in that run. */
  linesChanged: number | null;
}

/** An item in a run, as the item lists show it. */
export interface MetricsRow {
  id: string;
  runId: string;
  attempts: number;
  linesChanged: number | null;
}

/** The key of an item in a run in `itemMetrics`. */
export const metricsKey = (runId: string, itemId: string): string => `${runId}\n${itemId}`;

interface MetricsEvent {
  kind: "start" | "decided" | "usage";
  itemId: string;
  attempt: number | null;
  t: string | null;
  detail: string | null;
}

const METRICS_SQL = `WITH ids(id) AS (SELECT value FROM json_each(?))
  SELECT 'start' AS kind, item_id AS itemId, attempt, MIN(first_started_utc) AS t, NULL AS detail FROM steps
    WHERE item_id IN (SELECT id FROM ids) AND attempt >= 1 GROUP BY item_id, attempt
  UNION ALL SELECT 'decided', item_id, attempt, created_utc, NULL FROM outcomes
    WHERE item_id IN (SELECT id FROM ids) AND attempt >= 1
  UNION ALL SELECT 'usage', item_id, attempt, ts_utc, detail FROM events
    WHERE type = 'model_usage' AND run_id = ? AND item_id IN (SELECT id FROM ids)`;

function timeToFix(rows: readonly MetricsEvent[], last: number, runStartMs: number): number | null {
  if (last === 0) return null;
  const starts = rows.filter((r) => r.kind === "start" && (r.attempt ?? 0) <= last && r.t !== null).map((r) => Date.parse(r.t ?? ""));
  const decided = rows.find((r) => r.kind === "decided" && r.attempt === last)?.t;
  const start = Math.max(Math.min(...starts), Number.isNaN(runStartMs) ? -Infinity : runStartMs);
  const end = decided ? Date.parse(decided) : Number.NaN;
  return starts.length === 0 || !Number.isFinite(start) || Number.isNaN(end) || end < start ? null : end - start;
}

function metricsOfRun(ledger: Ledger, runId: string, rows: readonly MetricsRow[], out: Map<string, ItemMetrics>): void {
  const run = readRuns(ledger, runId)[0];
  const events = ledger.db.prepare(METRICS_SQL).all(JSON.stringify(rows.map((r) => r.id)), runId) as MetricsEvent[];
  const byItem = groupBy(events, (e) => e.itemId);
  const runStartMs = run === undefined ? Number.NaN : Date.parse(run.startedUtc);
  for (const row of rows) {
    const mine = byItem.get(row.id) ?? [];
    const usage = mine.filter((e) => e.kind === "usage").reduce<UsageTotals>((sum, e) => addUsage(sum, parseModelUsage(parseJson(e.detail))), EMPTY_USAGE);
    out.set(metricsKey(runId, row.id), { timeToFixMs: timeToFix(mine, row.attempts, runStartMs), usage, tokens: tokensOf(usage), linesChanged: row.linesChanged });
  }
}

/**
 * Time to fix, fixer tokens and cost, and lines changed of items in their runs, by `metricsKey`.
 * One query per run, whatever the number of rows.
 */
export function itemMetrics(ledger: Ledger, rows: readonly MetricsRow[]): Map<string, ItemMetrics> {
  const out = new Map<string, ItemMetrics>();
  for (const [runId, group] of groupBy(rows, (r) => r.runId)) metricsOfRun(ledger, runId, group, out);
  return out;
}

/** Items per run (each run's view, as on its page) of the runs of `kinds`. */
export function listRunItemResults(ledger: Ledger, kinds: readonly string[], range?: DateRange): ItemResult[] {
  const src = loadSources(ledger);
  const ids = runIdsInRange(ledger, range);
  return runResults(src).filter((r) => kinds.includes(r.kind) && (ids === null || ids.has(r.runId)));
}

export const scopeKinds = (scope: Scope): readonly string[] => SCOPE_KINDS[scope];

export interface NightBar {
  runId: string;
  startedUtc: string;
  kept: number;
  rejected: number;
}

export interface Overview {
  scope: Scope;
  runs: { live: number; bench: number; other: number };
  tally: Tally;
  keptFixes: KeptFix[];
  rejectionReasons: ReasonRow[];
  /** Kept and rejected per night run, oldest first. */
  nights: NightBar[];
}

export function buildOverview(ledger: Ledger, repo: string | null, scope: Scope = "live", range?: DateRange): Overview {
  const src = loadSources(ledger);
  const ids = runIdsInRange(ledger, range);
  const results = overallResults(src, SCOPE_KINDS[scope]).filter((r) => ids === null || ids.has(r.runId));
  const runs = readRuns(ledger).filter((r) => ids === null || ids.has(r.runId));
  const count = (group: RunRow["group"]): number => runs.filter((r) => groupOfKind(r.kind) === group).length;
  const byRun = groupBy(runResults(src), (r) => r.runId);
  const nights = runs
    .filter((r) => r.kind === "night")
    .reverse()
    .map((r) => {
      const t = tally(byRun.get(r.runId) ?? []);
      return { runId: r.runId, startedUtc: r.startedUtc, kept: t.kept, rejected: t.rejected };
    });
  return {
    scope,
    runs: { live: count("live"), bench: count("bench"), other: count("other") },
    tally: tally(results),
    keptFixes: keptFixes(results, repo),
    rejectionReasons: rejectionReasons(results),
    nights,
  };
}

export interface EventView {
  id: number;
  tsUtc: string;
  runId: string | null;
  type: string;
  itemId: string | null;
  attempt: number | null;
  step: string | null;
  /** The detail JSON as text, shortened. */
  detail: string | null;
}

interface RawEvent {
  id: number;
  tsUtc: string;
  runId: string | null;
  type: string;
  itemId: string | null;
  attempt: number | null;
  step: string | null;
  detail: string | null;
}

const EVENT_COLUMNS = "id, ts_utc AS tsUtc, run_id AS runId, type, item_id AS itemId, attempt, step, detail";

function toEventView(e: RawEvent): EventView {
  let detail = e.detail;
  if (detail !== null) {
    try {
      const parsed = JSON.parse(detail) as unknown;
      if (typeof parsed === "string") detail = parsed;
    } catch {
      // keep the raw text
    }
  }
  return { ...e, detail: detail === null ? null : shorten(detail) };
}

export interface CurrentWork {
  itemId: string;
  ruleKey: string | null;
  file: string | null;
  attempt: number | null;
  step: string | null;
}

export interface NowPanel {
  /** True when the last event is at most `downAfterMs` old. */
  alive: boolean;
  lastEventUtc: string | null;
  downAfterMs: number;
  run: { runId: string; kind: string; startedUtc: string; lastEventUtc: string } | null;
  current: CurrentWork | null;
  /** The last events, newest first. */
  events: EventView[];
}

const isRecent = (ts: string | null, nowMs: number): boolean => {
  const ms = ts === null ? Number.NaN : Date.parse(ts);
  return !Number.isNaN(ms) && nowMs - ms <= DOWN_AFTER_MS;
};

function currentWork(ledger: Ledger, runId: string): CurrentWork | null {
  const last = ledger.db
    .prepare("SELECT item_id AS itemId, attempt, step FROM events WHERE run_id = ? AND item_id IS NOT NULL ORDER BY id DESC LIMIT 1")
    .get(runId) as { itemId: string; attempt: number | null; step: string | null } | undefined;
  if (!last) return null;
  const running = ledger.db
    .prepare("SELECT attempt, step FROM steps WHERE item_id = ? AND status = 'running' ORDER BY rowid DESC LIMIT 1")
    .get(last.itemId) as { attempt: number; step: string } | undefined;
  const item = getItem(ledger, last.itemId);
  return {
    itemId: last.itemId,
    ruleKey: item?.ruleKey ?? null,
    file: item?.file ?? null,
    attempt: running?.attempt ?? last.attempt,
    step: running?.step ?? last.step,
  };
}

/** The run still going (no end, not exited, a recent event), its current work and the last events. */
export function buildNow(ledger: Ledger, nowIso?: string): NowPanel {
  const nowMs = Date.parse(nowIso ?? ledger.now());
  const events = (
    ledger.db.prepare(`SELECT ${EVENT_COLUMNS} FROM events ORDER BY id DESC LIMIT ?`).all(RECENT_EVENTS) as RawEvent[]
  ).map(toEventView);
  const lastEventUtc = events[0]?.tsUtc ?? null;
  const activity = listRunActivity(ledger);
  const going = readRuns(ledger)
    .filter((r) => r.endedUtc === null)
    .map((r) => ({ run: r, act: activity.get(r.runId) }))
    .filter((x): x is { run: RawRun; act: RunActivity } => x.act !== undefined && !x.act.exited && isRecent(x.act.lastEventUtc, nowMs))
    .sort((a, b) => b.act.lastId - a.act.lastId)[0];
  return {
    alive: isRecent(lastEventUtc, nowMs),
    lastEventUtc,
    downAfterMs: DOWN_AFTER_MS,
    run: going
      ? { runId: going.run.runId, kind: going.run.kind, startedUtc: going.run.startedUtc, lastEventUtc: going.act.lastEventUtc }
      : null,
    current: going ? currentWork(ledger, going.run.runId) : null,
    events,
  };
}

export interface EventFilter {
  runId?: string;
  itemId?: string;
  /** Leave out item events of attempts below this (closeouts are attempt 0). */
  minAttempt?: number;
  limit: number;
}

/** The newest events, newest first, of one run and/or one item when given. */
export function listEvents(ledger: Ledger, filter: EventFilter): EventView[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (filter.runId !== undefined) {
    where.push("run_id = ?");
    args.push(filter.runId);
  }
  if (filter.itemId !== undefined) {
    where.push("item_id = ?");
    args.push(filter.itemId);
  }
  if (filter.minAttempt !== undefined) {
    where.push("COALESCE(attempt, ?) >= ?");
    args.push(filter.minAttempt, filter.minAttempt);
  }
  const sql = `SELECT ${EVENT_COLUMNS} FROM events ${where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`} ORDER BY id DESC LIMIT ?`;
  return (ledger.db.prepare(sql).all(...args, filter.limit) as RawEvent[]).map(toEventView);
}

export interface StepOutputTail {
  name: string;
  tail: string;
}

export interface StepSummary {
  summary: string;
  outputs: StepOutputTail[];
}

function resultParts(body: Record<string, unknown>): string[] {
  const parts: string[] = [];
  const verdict = asStr(body.verdict);
  const reason = asStr(body.reasonCode) ?? asStr(body.reason_code);
  if (verdict !== null) parts.push(reason === null ? verdict : `${verdict} ${reason}`);
  else if (body.ok === false) parts.push(reason === null ? "failed" : `failed ${reason}`);
  else if (body.ok === true) parts.push("ok");
  const pr = asNum(body.number);
  if (pr !== null) parts.push(`PR #${pr}`);
  const exits = (["build", "test", "lint"] as const)
    .map((name) => [name, asNum(body[`${name}Exit`])] as const)
    .filter(([, code]) => code !== null)
    .map(([name, code]) => `${name} exit ${code}`);
  if (exits.length > 0) parts.push(exits.join(", "));
  const lines = asNum(body.linesChanged);
  if (lines !== null) parts.push(`${lines} lines`);
  const issues = asNum(body.newSonarIssues);
  if (issues !== null) parts.push(`new Sonar issues ${issues}`);
  const gate = asStr(body.gateStatus);
  if (gate !== null) parts.push(`gate ${gate}`);
  return parts;
}

/** A one-line summary of a step's result and its build/test/lint output tails. */
export function summarizeStep(status: string, result: Json | null): StepSummary {
  const body = asRecord(result);
  if (status === "skipped") {
    const why = asStr(body.reason);
    return { summary: why === null ? "skipped" : `skipped (${why})`, outputs: [] };
  }
  const parts = resultParts(body);
  const outputs = Object.entries(asRecord(body.output))
    .filter((e): e is [string, string] => typeof e[1] === "string" && e[1].length > 0)
    .map(([name, tail]) => ({ name, tail }));
  return { summary: parts.length === 0 ? status : parts.join(" · "), outputs };
}

export interface StepView extends StepSummary {
  step: string;
  status: string;
  startedUtc: string | null;
  finishedUtc: string | null;
  seconds: number | null;
}

export function secondsBetween(start: string | null, end: string | null): number | null {
  if (start === null || end === null) return null;
  const ms = Date.parse(end) - Date.parse(start);
  return Number.isFinite(ms) ? Math.round(ms / 100) / 10 : null;
}

function toStepView(s: StepRow): StepView {
  return {
    step: s.step,
    status: s.status,
    startedUtc: s.firstStartedUtc,
    finishedUtc: s.finishedUtc,
    seconds: secondsBetween(s.firstStartedUtc, s.finishedUtc),
    ...summarizeStep(s.status, s.result),
  };
}

export interface LessonView {
  id: string;
  text: string;
  status: string;
}

export interface AttemptView {
  attempt: number;
  /** The run that worked this attempt (not the scout run), or null when no run recorded it yet. */
  runId: string | null;
  verdict: string | null;
  reasonCode: string | null;
  prNumber: number | null;
  prUrl: string | null;
  linesChanged: number | null;
  diff: string | null;
  steps: StepView[];
  /** Lessons the memory step showed the fixer; a repair reuses those of attempt 1. */
  lessons: LessonView[];
}

/** The final result of an item: its last attempt with an outcome; attempts 0 when none. */
export interface FinalResult {
  verdict: string | null;
  reasonCode: string | null;
  attempts: number;
}

export interface ItemDetail {
  item: {
    id: string;
    /** The run of its final attempt; when not tried yet, the run that last took it up, else the scout run. */
    runId: string;
    /** The run that found the item; it did not work on it. */
    scoutedIn: string;
    ruleKey: string;
    file: string;
    issueKeys: string[];
    status: string;
    severity: string | null;
    benchOf: string | null;
    benchLabel: string | null;
    benchArm: string | null;
    retryOf: string | null;
  };
  /** Bench and repair copies made from this item, with their final results. */
  copies: ({ id: string; label: string | null; arm: string | null } & FinalResult)[];
  /** For a copy: the item it was copied from, with its final result. */
  original: ({ id: string } & FinalResult) | null;
  /** For a retry: the rejected item it retries, with its final result. */
  retried: ({ id: string } & FinalResult) | null;
  /** Retries queued for this item, with their final results. */
  retries: ({ id: string } & FinalResult)[];
  attempts: AttemptView[];
  closeout: StepView | null;
  events: EventView[];
}

function lessonsShown(ledger: Ledger, itemId: string, attempt: number): LessonView[] {
  const memory = getStep(ledger, { itemId, attempt, step: "memory" }) ?? getStep(ledger, { itemId, attempt: 1, step: "memory" });
  const ids = asRecord(memory?.result).lessonIds;
  const wanted = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
  if (wanted.length === 0) return [];
  const byId = new Map(getLessonsByIds(ledger, wanted).map((l) => [l.id, l]));
  return wanted.flatMap((id) => {
    const l = byId.get(id);
    return l ? [{ id: l.id, text: l.text, status: l.status }] : [];
  });
}

export function finalResult(results: readonly AttemptResult[] | undefined): FinalResult {
  const last = results?.at(-1);
  return { verdict: last?.verdict ?? null, reasonCode: last?.reasonCode ?? null, attempts: last?.attempt ?? 0 };
}

/** The run of the attempt's outcome, else of its latest item event. */
function attemptRunId(ledger: Ledger, itemId: string, attempt: number, results: readonly AttemptResult[]): string | null {
  const fromOutcome = results.find((a) => a.attempt === attempt)?.runId;
  if (fromOutcome !== undefined) return fromOutcome;
  const event = ledger.db
    .prepare("SELECT run_id AS runId FROM events WHERE item_id = ? AND attempt = ? AND run_id IS NOT NULL ORDER BY id DESC LIMIT 1")
    .get(itemId, attempt) as { runId: string } | undefined;
  return event?.runId ?? null;
}

function attemptView(ledger: Ledger, itemId: string, attempt: number, repo: string | null, results: readonly AttemptResult[]): AttemptView {
  const o = ledger.db
    .prepare("SELECT verdict, reason_code, pr_number, lines_changed, diff FROM outcomes WHERE item_id = ? AND attempt = ?")
    .get(itemId, attempt) as
    | { verdict: string; reason_code: string | null; pr_number: number | null; lines_changed: number | null; diff: string | null }
    | undefined;
  const prNumber = o?.pr_number ?? null;
  return {
    attempt,
    runId: attemptRunId(ledger, itemId, attempt, results),
    verdict: o?.verdict ?? null,
    reasonCode: o?.reason_code ?? null,
    prNumber,
    prUrl: prNumber === null ? null : prUrl(repo, prNumber),
    linesChanged: o?.lines_changed ?? null,
    diff: o?.diff ?? null,
    steps: listSteps(ledger, itemId, attempt).map(toStepView),
    lessons: lessonsShown(ledger, itemId, attempt),
  };
}

export function getItemDetail(ledger: Ledger, itemId: string, repo: string | null): ItemDetail | null {
  const item = getItem(ledger, itemId);
  if (!item) return null;
  const attempts = (
    ledger.db
      .prepare(
        `SELECT attempt FROM steps WHERE item_id = ? AND attempt >= 1
         UNION SELECT attempt FROM outcomes WHERE item_id = ? AND attempt >= 1 ORDER BY attempt`,
      )
      .all(itemId, itemId) as { attempt: number }[]
  ).map((r) => r.attempt);
  const copies = ledger.db
    .prepare("SELECT id, bench_label AS label, bench_arm AS arm FROM items WHERE bench_of = ? ORDER BY rowid")
    .all(itemId) as { id: string; label: string | null; arm: string | null }[];
  const retries = ledger.db.prepare("SELECT id FROM items WHERE retry_of = ? ORDER BY rowid").all(itemId) as { id: string }[];
  const closeout = getStep(ledger, { itemId, attempt: 0, step: "closeout" });
  const events = ledger.db.prepare(`SELECT ${EVENT_COLUMNS} FROM events WHERE item_id = ? ORDER BY id`).all(itemId) as RawEvent[];
  const results = attemptResultsByItem(ledger);
  const own = results.get(itemId) ?? [];
  const latestRun = listWorkedItems(ledger).findLast((w) => w.itemId === itemId)?.runId;
  return {
    item: {
      id: item.id,
      runId: own.at(-1)?.runId ?? latestRun ?? item.runId,
      scoutedIn: item.runId,
      ruleKey: item.ruleKey,
      file: item.file,
      issueKeys: item.issueKeys,
      status: item.status,
      severity: item.severity,
      benchOf: item.benchOf,
      benchLabel: item.benchLabel,
      benchArm: item.benchArm,
      retryOf: item.retryOf,
    },
    copies: copies.map((c) => ({ ...c, ...finalResult(results.get(c.id)) })),
    original: item.benchOf === null ? null : { id: item.benchOf, ...finalResult(results.get(item.benchOf)) },
    retried: item.retryOf === null ? null : { id: item.retryOf, ...finalResult(results.get(item.retryOf)) },
    retries: retries.map((r) => ({ id: r.id, ...finalResult(results.get(r.id)) })),
    attempts: attempts.map((a) => attemptView(ledger, itemId, a, repo, own)),
    closeout: closeout ? toStepView(closeout) : null,
    events: events.map(toEventView),
  };
}

export interface PairsSummary {
  set: string;
  lessons: string | null;
  repairRounds: number | null;
  n: number;
  b: number;
  c: number;
  keptRateWith: number | null;
  keptRateWithout: number | null;
  effect: number | null;
  interval: Interval | null;
  pHelps: number | null;
  pHarms: number | null;
  verdict: BenchVerdict;
  excluded: number;
}

export interface RepairSummary {
  corpus: number;
  limit: number | null;
  overall: RateLine;
  byReason: { reason: string; line: RateLine }[];
  excluded: { why: string; count: number }[];
}

export interface BenchEntry {
  label: string;
  kind: "pairs" | "repair";
  runId: string;
  startedUtc: string;
  pairs: PairsSummary | null;
  repair: RepairSummary | null;
  /** Set when the label's report could not be built. */
  error: string | null;
}

function pairsSummary(ledger: Ledger, label: string): PairsSummary {
  const r = buildCheckpoint(ledger, label);
  const s = r.stats;
  return {
    set: r.set,
    lessons: r.lessons,
    repairRounds: r.repair ?? null,
    n: s.n,
    b: s.b,
    c: s.c,
    keptRateWith: s.keptRateWith,
    keptRateWithout: s.keptRateWithout,
    effect: s.effect,
    interval: s.interval,
    pHelps: s.pHelps,
    pHarms: s.pHarms,
    verdict: s.verdict,
    excluded: s.excluded.length,
  };
}

function repairSummary(ledger: Ledger, label: string): RepairSummary {
  const r = buildRepairReport(ledger, label);
  return {
    corpus: r.corpus,
    limit: r.limit,
    overall: r.overall,
    byReason: r.byReason,
    excluded: r.excluded.map((g) => ({ why: g.why, count: g.items.length })),
  };
}

/** Every benchmark label, oldest first, with the summary of its kind. */
export function listBenchmarks(ledger: Ledger): BenchEntry[] {
  const runs = ledger.db
    .prepare("SELECT run_id AS runId, started_utc AS startedUtc FROM runs WHERE run_id LIKE ? ORDER BY started_utc, rowid")
    .all(`${BENCH_PREFIX}%`) as { runId: string; startedUtc: string }[];
  return runs.map(({ runId, startedUtc }) => {
    const label = runId.slice(BENCH_PREFIX.length);
    const kind = readBenchKind(ledger, label) === REPAIR_KIND ? "repair" : "pairs";
    const entry: BenchEntry = { label, kind, runId: benchRunId(label), startedUtc, pairs: null, repair: null, error: null };
    try {
      if (kind === "repair") entry.repair = repairSummary(ledger, label);
      else entry.pairs = pairsSummary(ledger, label);
    } catch (e) {
      entry.error = e instanceof Error ? e.message : String(e);
    }
    return entry;
  });
}

export interface TouchRow {
  key: string;
  tried: number;
  kept: number;
  rejected: number;
  keptRate: number | null;
  linesChanged: number;
}

export interface TouchPoints {
  scope: Scope;
  files: TouchRow[];
  directories: TouchRow[];
  rules: TouchRow[];
}

/** Tried items grouped by a key, most tried first; lines are those of each item's final attempt. */
export function groupTouch(results: readonly ItemResult[], keyOf: (r: ItemResult) => string): TouchRow[] {
  return [...groupBy(results.filter(isTried), keyOf)]
    .map(([key, rows]) => {
      const t = tally(rows);
      return {
        key,
        tried: t.tried,
        kept: t.kept,
        rejected: t.rejected,
        keptRate: t.finalKeptRate,
        linesChanged: rows.reduce((sum, r) => sum + (r.linesChanged ?? 0), 0),
      };
    })
    .sort((a, b) => b.tried - a.tried || b.linesChanged - a.linesChanged || a.key.localeCompare(b.key));
}

export interface NavTargets {
  latestRunId: string | null;
  latestItemId: string | null;
}

/** The newest run, and the item of the newest item event (else the newest item). */
export function navTargets(ledger: Ledger): NavTargets {
  const run = ledger.db.prepare("SELECT run_id AS id FROM runs ORDER BY started_utc DESC, rowid DESC LIMIT 1").get() as
    | { id: string }
    | undefined;
  const item = (ledger.db
    .prepare("SELECT e.item_id AS id FROM events e JOIN items i ON i.id = e.item_id ORDER BY e.id DESC LIMIT 1")
    .get() ?? ledger.db.prepare("SELECT id FROM items ORDER BY rowid DESC LIMIT 1").get()) as { id: string } | undefined;
  return { latestRunId: run?.id ?? null, latestItemId: item?.id ?? null };
}

export const directoryOf = (file: string): string => posix.dirname(file.replaceAll("\\", "/"));

export function buildTouchPoints(ledger: Ledger, scope: Scope = "live", range?: DateRange): TouchPoints {
  const results = listItemResults(ledger, { kinds: SCOPE_KINDS[scope] }, range);
  return {
    scope,
    files: groupTouch(results, (r) => r.file),
    directories: groupTouch(results, (r) => directoryOf(r.file)),
    rules: groupTouch(results, (r) => r.ruleKey),
  };
}
