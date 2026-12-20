import { readFileSync } from "node:fs";
import { posix } from "node:path";
import Database from "better-sqlite3";
import { benchRunId, readBenchKind, REPAIR_KIND } from "../bench/bench.js";
import { buildRepairReport, type RateLine } from "../bench/repair-report.js";
import { buildCheckpoint } from "../bench/report.js";
import { getItem, getLessonsByIds, getStep, listSteps, type Json, type Ledger, type StepRow } from "../ledger/db.js";
import type { BenchVerdict, Interval } from "../memory/bench-stats.js";
import { KEEP, REASONS } from "../reasons.js";
import { DOWN_AFTER_MS } from "../report/facts.js";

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

/** One item with its first-try and final (last attempt) result. `attempts` is 0 for an item not tried yet. */
export interface ItemResult {
  id: string;
  runId: string;
  kind: string;
  ruleKey: string;
  file: string;
  benchOf: string | null;
  attempts: number;
  verdict: string | null;
  reasonCode: string | null;
  firstVerdict: string | null;
  linesChanged: number | null;
  prNumber: number | null;
}

type ItemFilter = { kinds: readonly string[] } | { runId: string };

/** Items with their outcomes; attempt 0 (closeout) never counts as an attempt. */
export function listItemResults(ledger: Ledger, filter: ItemFilter): ItemResult[] {
  const byKinds = "kinds" in filter;
  const where = byKinds ? `r.kind IN (${filter.kinds.map(() => "?").join(", ") || "NULL"})` : "i.run_id = ?";
  const params = byKinds ? [...filter.kinds] : [filter.runId];
  return ledger.db
    .prepare(
      `WITH last AS (
         SELECT item_id, MAX(attempt) AS attempt FROM outcomes WHERE attempt >= 1 GROUP BY item_id
       ), pr AS (
         SELECT o1.item_id, o1.pr_number FROM outcomes o1
         WHERE o1.pr_number IS NOT NULL AND o1.attempt = (
           SELECT MAX(o2.attempt) FROM outcomes o2 WHERE o2.item_id = o1.item_id AND o2.pr_number IS NOT NULL)
       )
       SELECT i.id AS id, i.run_id AS runId, r.kind AS kind, i.rule_key AS ruleKey, i.file AS file,
         i.bench_of AS benchOf, COALESCE(l.attempt, 0) AS attempts, o.verdict AS verdict,
         o.reason_code AS reasonCode, f.verdict AS firstVerdict, o.lines_changed AS linesChanged,
         pr.pr_number AS prNumber
       FROM items i
       JOIN runs r ON r.run_id = i.run_id
       LEFT JOIN last l ON l.item_id = i.id
       LEFT JOIN outcomes o ON o.item_id = i.id AND o.attempt = l.attempt
       LEFT JOIN outcomes f ON f.item_id = i.id AND f.attempt = 1
       LEFT JOIN pr ON pr.item_id = i.id
       WHERE ${where}
       ORDER BY i.rowid`,
    )
    .all(...params) as ItemResult[];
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

interface RunActivity {
  lastId: number;
  lastEventUtc: string;
  exited: boolean;
  exitUtc: string | null;
}

/** Per run: its last event, and whether its latest process start was followed by an exit. */
function runActivity(ledger: Ledger): Map<string, RunActivity> {
  const rows = ledger.db
    .prepare(
      `SELECT run_id AS runId, MAX(id) AS lastId, MAX(ts_utc) AS lastEventUtc,
         MAX(CASE WHEN type = 'process_started' THEN id END) AS startId,
         MAX(CASE WHEN type = 'process_exited' THEN id END) AS exitId,
         MAX(CASE WHEN type = 'process_exited' THEN ts_utc END) AS exitUtc
       FROM events WHERE run_id IS NOT NULL GROUP BY run_id`,
    )
    .all() as { runId: string; lastId: number; lastEventUtc: string; startId: number | null; exitId: number | null; exitUtc: string | null }[];
  return new Map(
    rows.map((r) => {
      const exited = r.exitId !== null && (r.startId === null || r.exitId > r.startId);
      return [r.runId, { lastId: r.lastId, lastEventUtc: r.lastEventUtc, exited, exitUtc: exited ? r.exitUtc : null }];
    }),
  );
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

/** Every run, newest first. */
export function listRuns(ledger: Ledger): RunRow[] {
  const activity = runActivity(ledger);
  const byRun = groupBy(listItemResults(ledger, { kinds: ["night", "chaos", "test", "demo"] }), (r) => r.runId);
  return readRuns(ledger).map((run) => toRunRow(run, activity.get(run.runId), byRun.get(run.runId) ?? []));
}

export interface RunDetail {
  run: RunRow;
  items: (ItemResult & { prUrl: string | null })[];
}

export function getRunDetail(ledger: Ledger, runId: string, repo: string | null): RunDetail | null {
  const run = readRuns(ledger, runId)[0];
  if (!run) return null;
  const items = listItemResults(ledger, { runId });
  return {
    run: toRunRow(run, runActivity(ledger).get(runId), items),
    items: items.map((r) => ({ ...r, prUrl: r.prNumber === null ? null : prUrl(repo, r.prNumber) })),
  };
}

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

export function buildOverview(ledger: Ledger, repo: string | null, scope: Scope = "live"): Overview {
  const results = listItemResults(ledger, { kinds: SCOPE_KINDS[scope] });
  const runs = readRuns(ledger);
  const count = (group: RunRow["group"]): number => runs.filter((r) => groupOfKind(r.kind) === group).length;
  const byRun = groupBy(results, (r) => r.runId);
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
  const activity = runActivity(ledger);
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

export interface ItemDetail {
  item: {
    id: string;
    runId: string;
    ruleKey: string;
    file: string;
    issueKeys: string[];
    status: string;
    severity: string | null;
    benchOf: string | null;
    benchLabel: string | null;
    benchArm: string | null;
  };
  /** Bench copies made from this item. */
  copies: { id: string; label: string | null; arm: string | null }[];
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

function attemptView(ledger: Ledger, itemId: string, attempt: number, repo: string | null): AttemptView {
  const o = ledger.db
    .prepare("SELECT verdict, reason_code, pr_number, lines_changed, diff FROM outcomes WHERE item_id = ? AND attempt = ?")
    .get(itemId, attempt) as
    | { verdict: string; reason_code: string | null; pr_number: number | null; lines_changed: number | null; diff: string | null }
    | undefined;
  const prNumber = o?.pr_number ?? null;
  return {
    attempt,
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
  const closeout = getStep(ledger, { itemId, attempt: 0, step: "closeout" });
  const events = ledger.db.prepare(`SELECT ${EVENT_COLUMNS} FROM events WHERE item_id = ? ORDER BY id`).all(itemId) as RawEvent[];
  return {
    item: {
      id: item.id,
      runId: item.runId,
      ruleKey: item.ruleKey,
      file: item.file,
      issueKeys: item.issueKeys,
      status: item.status,
      severity: item.severity,
      benchOf: item.benchOf,
      benchLabel: item.benchLabel,
      benchArm: item.benchArm,
    },
    copies,
    attempts: attempts.map((a) => attemptView(ledger, itemId, a, repo)),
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

export function buildTouchPoints(ledger: Ledger, scope: Scope = "live"): TouchPoints {
  const results = listItemResults(ledger, { kinds: SCOPE_KINDS[scope] });
  return {
    scope,
    files: groupTouch(results, (r) => r.file),
    directories: groupTouch(results, (r) => directoryOf(r.file)),
    rules: groupTouch(results, (r) => r.ruleKey),
  };
}
