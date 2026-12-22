import { readFileSync } from "node:fs";
import Database from "better-sqlite3";

export type RunKind = "night" | "chaos" | "test" | "demo";
export type StepStatus = "pending" | "running" | "done" | "skipped" | "interrupted";
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface Ledger {
  readonly db: Database.Database;
  readonly now: () => string;
  readonly onEvent?: (e: LedgerEvent) => void;
}

export interface OpenLedgerOptions {
  now?: () => string;
  onEvent?: (e: LedgerEvent) => void;
}

export interface StepKey {
  itemId: string;
  attempt: number;
  step: string;
}

export interface StepRow extends StepKey {
  status: StepStatus;
  interruptedCount: number;
  result: Json | null;
  firstStartedUtc: string | null;
  finishedUtc: string | null;
}

export interface Outcome {
  itemId: string;
  attempt: number;
  verdict: string;
  reasonCode?: string | null;
  humanDecision?: string | null;
}

export interface LedgerEvent {
  id: number;
  tsUtc: string;
  runId: string | null;
  type: string;
  itemId: string | null;
  attempt: number | null;
  step: string | null;
  detail: Json | null;
}

export interface NewEvent {
  runId?: string | null;
  type: string;
  itemId?: string | null;
  attempt?: number | null;
  step?: string | null;
  detail?: Json | null;
}

const defaultNow = (): string => new Date().toISOString();

const OUTCOME_DETAIL_COLUMNS: readonly (readonly [string, string])[] = [
  ["run_id", "TEXT"],
  ["rule_key", "TEXT"],
  ["file", "TEXT"],
  ["lines_changed", "INTEGER"],
  ["diff", "TEXT"],
  ["context", "TEXT"],
  ["issue_messages", "TEXT"],
  ["pr_number", "INTEGER"],
  ["created_utc", "TEXT"],
  ["decided_utc", "TEXT"],
  ["detail_error", "TEXT"],
];

function tableColumns(db: Database.Database, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
}

function migrateOutcomes(db: Database.Database): void {
  const migrate = db.transaction(() => {
    if ((db.pragma("user_version", { simple: true }) as number) >= 1) return;
    const have = new Set(tableColumns(db, "outcomes"));
    for (const [name, type] of OUTCOME_DETAIL_COLUMNS) {
      if (!have.has(name)) db.exec(`ALTER TABLE outcomes ADD COLUMN ${name} ${type}`);
    }
    db.pragma("user_version = 1");
  });
  migrate.immediate();
}

const ADAPTATIONS_DDL = `
CREATE TABLE IF NOT EXISTS adaptations (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('lessons', 'repair', 'prompt_hint')),
  name TEXT NOT NULL,
  params TEXT,
  status TEXT NOT NULL CHECK (status IN ('candidate', 'adopted', 'rejected', 'retired')),
  evidence_label TEXT,
  verdict TEXT,
  effect REAL,
  ci_low REAL,
  ci_high REAL,
  n INTEGER,
  decided_utc TEXT,
  note TEXT,
  created_utc TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS adaptations_kind_label ON adaptations (kind, evidence_label);
`;

export function openLedger(path: string, options: OpenLedgerOptions = {}): Ledger {
  const db = new Database(path);
  db.pragma("busy_timeout = 5000");
  db.pragma("journal_mode = WAL");
  db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  const itemColumns = tableColumns(db, "items");
  for (const name of ["severity", "bench_of", "bench_label", "bench_arm", "retry_of"]) {
    if (!itemColumns.includes(name)) db.exec(`ALTER TABLE items ADD COLUMN ${name} TEXT`);
  }
  if (!itemColumns.includes("plan_rank")) db.exec("ALTER TABLE items ADD COLUMN plan_rank INTEGER");
  migrateOutcomes(db);
  if (!tableColumns(db, "lessons").includes("match_text")) db.exec("ALTER TABLE lessons ADD COLUMN match_text TEXT");
  db.exec(ADAPTATIONS_DDL);
  return { db, now: options.now ?? defaultNow, onEvent: options.onEvent };
}

export function closeLedger(ledger: Ledger): void {
  ledger.db.close();
}

export function createRun(ledger: Ledger, runId: string, kind: RunKind): void {
  ledger.db
    .prepare("INSERT OR IGNORE INTO runs (run_id, kind, started_utc) VALUES (?, ?, ?)")
    .run(runId, kind, ledger.now());
}

export interface NewItem {
  id: string;
  runId: string;
  ruleKey: string;
  file: string;
  issueKeys?: string[];
  baseSha?: string | null;
  severity?: string | null;
  benchOf?: string | null;
  benchLabel?: string | null;
  benchArm?: string | null;
  retryOf?: string | null;
}

export function insertItem(ledger: Ledger, item: NewItem): void {
  ledger.db
    .prepare(
      `INSERT OR IGNORE INTO items
         (id, run_id, rule_key, file, issue_keys, base_sha, severity, bench_of, bench_label, bench_arm, retry_of)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      item.id,
      item.runId,
      item.ruleKey,
      item.file,
      JSON.stringify(item.issueKeys ?? []),
      item.baseSha ?? null,
      item.severity ?? null,
      item.benchOf ?? null,
      item.benchLabel ?? null,
      item.benchArm ?? null,
      item.retryOf ?? null,
    );
}

export function getItemRunId(ledger: Ledger, itemId: string): string | null {
  const row = ledger.db.prepare("SELECT run_id FROM items WHERE id = ?").get(itemId) as
    | { run_id: string }
    | undefined;
  return row?.run_id ?? null;
}

interface RawStep {
  item_id: string;
  attempt: number;
  step: string;
  status: StepStatus;
  interrupted_count: number;
  result: string | null;
  first_started_utc: string | null;
  finished_utc: string | null;
}

function toStepRow(raw: RawStep): StepRow {
  return {
    itemId: raw.item_id,
    attempt: raw.attempt,
    step: raw.step,
    status: raw.status,
    interruptedCount: raw.interrupted_count,
    result: raw.result === null ? null : (JSON.parse(raw.result) as Json),
    firstStartedUtc: raw.first_started_utc,
    finishedUtc: raw.finished_utc,
  };
}

export function getStep(ledger: Ledger, key: StepKey): StepRow | undefined {
  const raw = ledger.db
    .prepare("SELECT * FROM steps WHERE item_id = ? AND attempt = ? AND step = ?")
    .get(key.itemId, key.attempt, key.step) as RawStep | undefined;
  return raw ? toStepRow(raw) : undefined;
}

/** The attempt steps of one attempt; the `memory` sub-step row of `fixed` is not listed. */
export function listSteps(ledger: Ledger, itemId: string, attempt: number): StepRow[] {
  const rows = ledger.db
    .prepare("SELECT * FROM steps WHERE item_id = ? AND attempt = ? AND step <> 'memory' ORDER BY rowid")
    .all(itemId, attempt) as RawStep[];
  return rows.map(toStepRow);
}

export function startStep(ledger: Ledger, key: StepKey): void {
  ledger.db
    .prepare(
      `INSERT INTO steps (item_id, attempt, step, status, first_started_utc)
       VALUES (@itemId, @attempt, @step, 'running', @now)
       ON CONFLICT (item_id, attempt, step) DO UPDATE SET
         status = 'running',
         first_started_utc = COALESCE(steps.first_started_utc, excluded.first_started_utc)`,
    )
    .run({ ...key, now: ledger.now() });
}

export function finishStep(
  ledger: Ledger,
  key: StepKey,
  status: "done" | "skipped",
  result: Json,
): void {
  const now = ledger.now();
  ledger.db
    .prepare(
      `INSERT INTO steps (item_id, attempt, step, status, result, first_started_utc, finished_utc)
       VALUES (@itemId, @attempt, @step, @status, @result, @now, @now)
       ON CONFLICT (item_id, attempt, step) DO UPDATE SET
         status = excluded.status,
         result = excluded.result,
         finished_utc = excluded.finished_utc`,
    )
    .run({ ...key, status, result: JSON.stringify(result), now });
}

export function interruptRunning(ledger: Ledger, runKind: RunKind): StepRow[] {
  const bump = runKind === "night" ? 1 : 0;
  const mark = ledger.db.transaction(() => {
    const raws = ledger.db
      .prepare("SELECT * FROM steps WHERE status = 'running' ORDER BY rowid")
      .all() as RawStep[];
    ledger.db
      .prepare(
        `UPDATE steps SET status = 'interrupted', interrupted_count = interrupted_count + ?
         WHERE status = 'running'`,
      )
      .run(bump);
    return raws.map((raw) =>
      toStepRow({
        ...raw,
        status: "interrupted",
        interrupted_count: raw.interrupted_count + bump,
      }),
    );
  });
  return mark();
}

export interface OutcomeDetail {
  runId: string | null;
  ruleKey: string | null;
  file: string | null;
  linesChanged: number | null;
  diff: string | null;
  context: string | null;
  issueMessages: string | null;
  prNumber: number | null;
  detailError: string | null;
}

export const EMPTY_OUTCOME_DETAIL: OutcomeDetail = {
  runId: null,
  ruleKey: null,
  file: null,
  linesChanged: null,
  diff: null,
  context: null,
  issueMessages: null,
  prNumber: null,
  detailError: null,
};

/**
 * The single write path for outcomes. Verdict, reason and creation time are fixed by the first
 * write; a later write only fills detail columns that are still null.
 */
export function writeOutcome(
  ledger: Ledger,
  outcome: Outcome,
  detail: Partial<OutcomeDetail> = {},
): void {
  const d = { ...EMPTY_OUTCOME_DETAIL, ...detail };
  ledger.db
    .prepare(
      `INSERT INTO outcomes (item_id, attempt, verdict, reason_code, human_decision,
         run_id, rule_key, file, lines_changed, diff, context, issue_messages, pr_number,
         created_utc, detail_error)
       VALUES (@itemId, @attempt, @verdict, @reasonCode, @humanDecision,
         @runId, @ruleKey, @file, @linesChanged, @diff, @context, @issueMessages, @prNumber,
         @createdUtc, @detailError)
       ON CONFLICT (item_id, attempt) DO UPDATE SET
         run_id = COALESCE(outcomes.run_id, excluded.run_id),
         rule_key = COALESCE(outcomes.rule_key, excluded.rule_key),
         file = COALESCE(outcomes.file, excluded.file),
         lines_changed = COALESCE(outcomes.lines_changed, excluded.lines_changed),
         diff = COALESCE(outcomes.diff, excluded.diff),
         context = COALESCE(outcomes.context, excluded.context),
         issue_messages = COALESCE(outcomes.issue_messages, excluded.issue_messages),
         pr_number = COALESCE(outcomes.pr_number, excluded.pr_number),
         detail_error = COALESCE(outcomes.detail_error, excluded.detail_error)`,
    )
    .run({
      itemId: outcome.itemId,
      attempt: outcome.attempt,
      verdict: outcome.verdict,
      reasonCode: outcome.reasonCode ?? null,
      humanDecision: outcome.humanDecision ?? null,
      ...d,
      createdUtc: ledger.now(),
    });
}

export interface MemoryOutcome {
  itemId: string;
  attempt: number;
  verdict: string;
  reasonCode: string | null;
  humanDecision: string | null;
  runId: string | null;
  ruleKey: string | null;
  file: string | null;
  linesChanged: number | null;
  diff: string;
  context: string | null;
  issueMessages: string | null;
  prNumber: number | null;
  createdUtc: string | null;
  decidedUtc: string | null;
  detailError: string | null;
}

function toMemoryOutcome(r: Record<string, unknown>): MemoryOutcome {
  return {
    itemId: r.item_id as string,
    attempt: r.attempt as number,
    verdict: r.verdict as string,
    reasonCode: r.reason_code as string | null,
    humanDecision: r.human_decision as string | null,
    runId: r.run_id as string | null,
    ruleKey: r.rule_key as string | null,
    file: r.file as string | null,
    linesChanged: r.lines_changed as number | null,
    diff: r.diff as string,
    context: r.context as string | null,
    issueMessages: r.issue_messages as string | null,
    prNumber: r.pr_number as number | null,
    createdUtc: r.created_utc as string | null,
    decidedUtc: r.decided_utc as string | null,
    detailError: r.detail_error as string | null,
  };
}

/** Outcomes with a stored diff, from night and test runs, oldest first; benchmark copies are left out. */
export function listMemoryOutcomes(ledger: Ledger): MemoryOutcome[] {
  const rows = ledger.db
    .prepare(
      `SELECT * FROM outcomes
       WHERE diff IS NOT NULL AND (run_id LIKE 'night-%' OR run_id LIKE 'test-%')
         AND item_id NOT IN (SELECT id FROM items WHERE bench_of IS NOT NULL)
       ORDER BY rowid`,
    )
    .all() as Record<string, unknown>[];
  return rows.map(toMemoryOutcome);
}

export interface DistillOutcome extends MemoryOutcome {
  benchOf: string | null;
}

/** Outcomes with a stored diff, including benchmark copies, oldest first. */
export function listDistillOutcomes(ledger: Ledger): DistillOutcome[] {
  const rows = ledger.db
    .prepare(
      `SELECT o.*, i.bench_of AS bench_of FROM outcomes o LEFT JOIN items i ON i.id = o.item_id
       WHERE o.diff IS NOT NULL ORDER BY o.rowid`,
    )
    .all() as Record<string, unknown>[];
  return rows.map((r) => ({ ...toMemoryOutcome(r), benchOf: r.bench_of as string | null }));
}

/** One outcome with a stored diff, or undefined. */
export function getMemoryOutcome(ledger: Ledger, itemId: string, attempt: number): MemoryOutcome | undefined {
  const row = ledger.db
    .prepare("SELECT * FROM outcomes WHERE item_id = ? AND attempt = ? AND diff IS NOT NULL")
    .get(itemId, attempt) as Record<string, unknown> | undefined;
  return row ? toMemoryOutcome(row) : undefined;
}

export type LessonStatus = "candidate" | "promoted" | "retired";

export interface Lesson {
  id: string;
  ruleKey: string;
  reasonCode: string;
  text: string;
  sourceItemIds: string[];
  status: LessonStatus;
  createdUtc: string | null;
  statusUtc: string | null;
  statusNote: string | null;
  matchText: string | null;
}

export interface NewLesson {
  id: string;
  ruleKey: string;
  reasonCode: string;
  text: string;
  sourceItemIds: string[];
  matchText?: string | null;
}

function toLesson(r: Record<string, unknown>): Lesson {
  return {
    id: r.id as string,
    ruleKey: r.rule_key as string,
    reasonCode: r.reason_code as string,
    text: r.text as string,
    sourceItemIds: JSON.parse(r.source_item_ids as string) as string[],
    status: r.status as LessonStatus,
    createdUtc: r.created_utc as string | null,
    statusUtc: r.status_utc as string | null,
    statusNote: r.status_note as string | null,
    matchText: (r.match_text as string | null | undefined) ?? null,
  };
}

/** Stores a candidate lesson; returns false when the id already exists. */
export function insertLesson(ledger: Ledger, lesson: NewLesson): boolean {
  const now = ledger.now();
  const res = ledger.db
    .prepare(
      `INSERT OR IGNORE INTO lessons
         (id, rule_key, reason_code, text, source_item_ids, status, created_utc, status_utc, match_text)
       VALUES (?, ?, ?, ?, ?, 'candidate', ?, ?, ?)`,
    )
    .run(
      lesson.id,
      lesson.ruleKey,
      lesson.reasonCode,
      lesson.text,
      JSON.stringify(lesson.sourceItemIds),
      now,
      now,
      lesson.matchText ?? null,
    );
  return res.changes > 0;
}

export function listLessons(
  ledger: Ledger,
  filter: { statuses?: readonly LessonStatus[]; ruleKey?: string } = {},
): Lesson[] {
  const rows = ledger.db.prepare("SELECT * FROM lessons ORDER BY rowid").all() as Record<string, unknown>[];
  return rows
    .map(toLesson)
    .filter((l) => (filter.statuses === undefined || filter.statuses.includes(l.status)) && (filter.ruleKey === undefined || l.ruleKey === filter.ruleKey));
}

export function getLessonsByIds(ledger: Ledger, ids: readonly string[]): Lesson[] {
  const byId = new Map(listLessons(ledger).map((l) => [l.id, l]));
  return ids.flatMap((id) => {
    const l = byId.get(id);
    return l ? [l] : [];
  });
}

export function setLessonStatus(ledger: Ledger, id: string, status: LessonStatus, note: string | null): boolean {
  const res = ledger.db
    .prepare("UPDATE lessons SET status = ?, status_utc = ?, status_note = ? WHERE id = ?")
    .run(status, ledger.now(), note, id);
  return res.changes > 0;
}

export function listOutcomes(ledger: Ledger, itemId: string): Outcome[] {
  const rows = ledger.db
    .prepare("SELECT * FROM outcomes WHERE item_id = ? ORDER BY attempt")
    .all(itemId) as {
    item_id: string;
    attempt: number;
    verdict: string;
    reason_code: string | null;
    human_decision: string | null;
  }[];
  return rows.map((r) => ({
    itemId: r.item_id,
    attempt: r.attempt,
    verdict: r.verdict,
    reasonCode: r.reason_code,
    humanDecision: r.human_decision,
  }));
}

interface RawEvent {
  id: number;
  ts_utc: string;
  run_id: string | null;
  type: string;
  item_id: string | null;
  attempt: number | null;
  step: string | null;
  detail: string | null;
}

function toEvent(r: RawEvent): LedgerEvent {
  return {
    id: r.id,
    tsUtc: r.ts_utc,
    runId: r.run_id,
    type: r.type,
    itemId: r.item_id,
    attempt: r.attempt,
    step: r.step,
    detail: r.detail === null ? null : (JSON.parse(r.detail) as Json),
  };
}

export function recordEvent(ledger: Ledger, event: NewEvent): void {
  const info = ledger.db
    .prepare(
      `INSERT INTO events (ts_utc, run_id, type, item_id, attempt, step, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      ledger.now(),
      event.runId ?? null,
      event.type,
      event.itemId ?? null,
      event.attempt ?? null,
      event.step ?? null,
      event.detail === undefined || event.detail === null ? null : JSON.stringify(event.detail),
    );
  if (ledger.onEvent) {
    const raw = ledger.db.prepare("SELECT * FROM events WHERE id = ?").get(info.lastInsertRowid) as RawEvent;
    ledger.onEvent(toEvent(raw));
  }
}

export function listEvents(ledger: Ledger, runId: string): LedgerEvent[] {
  const rows = ledger.db
    .prepare("SELECT * FROM events WHERE run_id = ? ORDER BY id")
    .all(runId) as RawEvent[];
  return rows.map(toEvent);
}

export type ItemStatus = "queued" | "claimed" | "kept" | "rejected" | "window_end";

export interface ItemRow {
  id: string;
  runId: string;
  ruleKey: string;
  file: string;
  issueKeys: string[];
  status: ItemStatus;
  baseSha: string | null;
  severity: string | null;
  benchOf: string | null;
  benchLabel: string | null;
  benchArm: string | null;
  retryOf: string | null;
  planRank: number | null;
}

interface RawItem {
  id: string;
  run_id: string;
  rule_key: string;
  file: string;
  issue_keys: string;
  status: ItemStatus;
  base_sha: string | null;
  severity: string | null;
  bench_of?: string | null;
  bench_label?: string | null;
  bench_arm?: string | null;
  retry_of?: string | null;
  plan_rank?: number | null;
}

function toItemRow(raw: RawItem): ItemRow {
  return {
    id: raw.id,
    runId: raw.run_id,
    ruleKey: raw.rule_key,
    file: raw.file,
    issueKeys: JSON.parse(raw.issue_keys) as string[],
    status: raw.status,
    baseSha: raw.base_sha,
    severity: raw.severity ?? null,
    benchOf: raw.bench_of ?? null,
    benchLabel: raw.bench_label ?? null,
    benchArm: raw.bench_arm ?? null,
    retryOf: raw.retry_of ?? null,
    planRank: raw.plan_rank ?? null,
  };
}

export function getItem(ledger: Ledger, id: string): ItemRow | undefined {
  const raw = ledger.db.prepare("SELECT * FROM items WHERE id = ?").get(id) as RawItem | undefined;
  return raw ? toItemRow(raw) : undefined;
}

export function listItemIds(ledger: Ledger): string[] {
  const rows = ledger.db.prepare("SELECT id FROM items ORDER BY rowid").all() as { id: string }[];
  return rows.map((r) => r.id);
}

export function setItemStatus(ledger: Ledger, id: string, status: ItemStatus): void {
  ledger.db.prepare("UPDATE items SET status = ? WHERE id = ?").run(status, id);
}

export function claimItem(ledger: Ledger, id: string): boolean {
  const res = ledger.db
    .prepare("UPDATE items SET status = 'claimed' WHERE id = ? AND status = 'queued'")
    .run(id);
  return res.changes > 0;
}

export function nextItem(ledger: Ledger, pausedRules: Iterable<string> = []): ItemRow | undefined {
  const paused = new Set(pausedRules);
  const rows = ledger.db
    .prepare(
      `SELECT * FROM items WHERE status IN ('claimed', 'queued')
         AND bench_of IS NULL AND id NOT IN (SELECT item_id FROM benchmark_items)
       ORDER BY (status = 'claimed') DESC, (plan_rank IS NULL), plan_rank, rowid`,
    )
    .all() as RawItem[];
  const raw = rows.find((r) => r.status === "claimed" || !paused.has(r.rule_key));
  return raw ? toItemRow(raw) : undefined;
}

/** The next queued items for the dispatcher: not paused, not benchmark-reserved, by rowid. */
export function listPlanCandidates(ledger: Ledger, pausedRules: Iterable<string>, limit: number): ItemRow[] {
  const paused = new Set(pausedRules);
  const rows = ledger.db
    .prepare(
      `SELECT * FROM items WHERE status = 'queued'
         AND bench_of IS NULL AND id NOT IN (SELECT item_id FROM benchmark_items)
       ORDER BY rowid`,
    )
    .all() as RawItem[];
  return rows.filter((r) => !paused.has(r.rule_key)).slice(0, limit).map(toItemRow);
}

/** True when a queued, unpaused, non-benchmark item already has a plan rank. */
export function hasRankedQueued(ledger: Ledger, pausedRules: Iterable<string>): boolean {
  const paused = new Set(pausedRules);
  const rows = ledger.db
    .prepare(
      `SELECT rule_key FROM items WHERE status = 'queued' AND plan_rank IS NOT NULL
         AND bench_of IS NULL AND id NOT IN (SELECT item_id FROM benchmark_items)`,
    )
    .all() as { rule_key: string }[];
  return rows.some((r) => !paused.has(r.rule_key));
}

/** Sets plan_rank 1..n for the ids in the given order. Call inside the caller's transaction. */
export function setPlanRanks(ledger: Ledger, orderedIds: readonly string[]): void {
  const update = ledger.db.prepare("UPDATE items SET plan_rank = ? WHERE id = ?");
  orderedIds.forEach((id, i) => update.run(i + 1, id));
}

export function listBenchmarkItems(ledger: Ledger): string[] {
  const rows = ledger.db.prepare("SELECT item_id FROM benchmark_items ORDER BY rowid").all() as {
    item_id: string;
  }[];
  return rows.map((r) => r.item_id);
}

export function insertBenchmarkItems(ledger: Ledger, ids: string[]): void {
  const insert = ledger.db.prepare("INSERT OR IGNORE INTO benchmark_items (item_id, reserved_utc) VALUES (?, ?)");
  ledger.db.transaction(() => {
    for (const id of ids) insert.run(id, ledger.now());
  })();
}

export const MAIN_SET = "main";

/** Items of a named set in reservation order. Set "main" reads benchmark_items. */
export function listSetItems(ledger: Ledger, setName: string): string[] {
  if (setName === MAIN_SET) return listBenchmarkItems(ledger);
  const rows = ledger.db
    .prepare("SELECT item_id FROM benchmark_sets WHERE set_name = ? ORDER BY rowid")
    .all(setName) as { item_id: string }[];
  return rows.map((r) => r.item_id);
}

export function insertSetItems(ledger: Ledger, setName: string, ids: string[]): void {
  if (setName === MAIN_SET) {
    insertBenchmarkItems(ledger, ids);
    return;
  }
  const insert = ledger.db.prepare(
    "INSERT OR IGNORE INTO benchmark_sets (item_id, set_name, reserved_utc) VALUES (?, ?, ?)",
  );
  ledger.db.transaction(() => {
    for (const id of ids) insert.run(id, setName, ledger.now());
  })();
}

/**
 * Original items (not bench copies) with a REJECT outcome on the item or on one of its bench copies,
 * for any reason except the given skipped one. Oldest first.
 */
export function listRejectedItems(ledger: Ledger, skippedReason: string): string[] {
  const rows = ledger.db
    .prepare(
      `SELECT i.id FROM items i
       WHERE i.bench_of IS NULL AND EXISTS (
         SELECT 1 FROM outcomes o
         WHERE o.verdict = 'REJECT' AND (o.reason_code IS NULL OR o.reason_code <> ?)
           AND (o.item_id = i.id OR o.item_id IN (SELECT c.id FROM items c WHERE c.bench_of = i.id))
       )
       ORDER BY i.rowid`,
    )
    .all(skippedReason) as { id: string }[];
  return rows.map((r) => r.id);
}

export interface LiveLastAttempt {
  itemId: string;
  attempt: number;
  verdict: string;
  reasonCode: string | null;
  ruleKey: string;
  file: string;
  diff: string | null;
}

/**
 * The last attempt of each live item (no bench copy, not reserved for a benchmark, no chaos or demo run),
 * most recent first.
 */
export function listLiveLastAttempts(ledger: Ledger): LiveLastAttempt[] {
  return ledger.db
    .prepare(
      `SELECT o.item_id AS itemId, o.attempt AS attempt, o.verdict AS verdict, o.reason_code AS reasonCode,
              i.rule_key AS ruleKey, i.file AS file, o.diff AS diff
       FROM outcomes o JOIN items i ON i.id = o.item_id
       WHERE i.bench_of IS NULL
         AND i.id NOT IN (SELECT item_id FROM benchmark_items)
         AND i.id NOT IN (SELECT item_id FROM benchmark_sets)
         AND COALESCE(o.run_id, i.run_id) NOT LIKE 'chaos-%'
         AND COALESCE(o.run_id, i.run_id) NOT LIKE 'demo-%'
         AND o.attempt = (SELECT MAX(l.attempt) FROM outcomes l WHERE l.item_id = o.item_id AND l.attempt >= 1)
       ORDER BY COALESCE(o.created_utc, '') DESC, o.rowid DESC`,
    )
    .all() as LiveLastAttempt[];
}

export interface TestCandidate {
  id: string;
  ruleKey: string;
  file: string;
  issueKeys: string[];
}

/**
 * Finished live items a guidance test may use, most recently finished first: kept or rejected, with a base
 * commit, no bench copy, no chaos or demo run, and not reserved for a benchmark. The sets of earlier
 * guidance tests (`improve-<n>`) do not count as reserved.
 */
export function listTestCandidates(ledger: Ledger): TestCandidate[] {
  const rows = ledger.db
    .prepare(
      `SELECT i.id, i.rule_key, i.file, i.issue_keys
       FROM outcomes o JOIN items i ON i.id = o.item_id
       WHERE i.bench_of IS NULL AND i.status IN ('kept', 'rejected') AND i.base_sha IS NOT NULL
         AND i.id NOT IN (SELECT item_id FROM benchmark_items)
         AND i.id NOT IN (SELECT item_id FROM benchmark_sets WHERE set_name NOT LIKE 'improve-%')
         AND COALESCE(o.run_id, i.run_id) NOT LIKE 'chaos-%'
         AND COALESCE(o.run_id, i.run_id) NOT LIKE 'demo-%'
         AND o.attempt = (SELECT MAX(l.attempt) FROM outcomes l WHERE l.item_id = o.item_id AND l.attempt >= 1)
       ORDER BY COALESCE(o.created_utc, '') DESC, o.rowid DESC`,
    )
    .all() as { id: string; rule_key: string; file: string; issue_keys: string }[];
  return rows.map((r) => ({ id: r.id, ruleKey: r.rule_key, file: r.file, issueKeys: JSON.parse(r.issue_keys) as string[] }));
}

/** The time the first fixer of any of the items started, or null when none has. */
export function firstFixerStart(ledger: Ledger, itemIds: readonly string[]): string | null {
  const row = ledger.db
    .prepare(
      "SELECT MIN(first_started_utc) AS first FROM steps WHERE step = 'fixed' AND item_id IN (SELECT value FROM json_each(?))",
    )
    .get(JSON.stringify(itemIds)) as { first: string | null };
  return row.first;
}

/** The events of every self-improvement cycle run, oldest first. */
export function listCycleEvents(ledger: Ledger): LedgerEvent[] {
  const rows = ledger.db
    .prepare("SELECT * FROM events WHERE run_id LIKE 'improve-%' AND type LIKE 'improve~_%' ESCAPE '~' ORDER BY id")
    .all() as RawEvent[];
  return rows.map(toEvent);
}

/** Lets a run that is started again use the fixer, after an earlier invocation stopped it. */
export function resumeFixer(ledger: Ledger, runId: string): void {
  ledger.db.prepare("UPDATE fixer_state SET stopped_reason = NULL WHERE run_id = ?").run(runId);
}

export interface RejectedLiveItem {
  id: string;
  ruleKey: string;
  file: string;
  issueKeys: string[];
  severity: string | null;
  /** Reason code of the item's last outcome, or null when none was recorded. */
  previousReason: string | null;
}

/**
 * Live items whose final status is rejected, that are not reserved for a benchmark and have no retry yet,
 * oldest first.
 */
export function listRetryable(ledger: Ledger): RejectedLiveItem[] {
  const rows = ledger.db
    .prepare(
      `SELECT i.id, i.rule_key, i.file, i.issue_keys, i.severity,
              (SELECT o.reason_code FROM outcomes o WHERE o.item_id = i.id ORDER BY o.attempt DESC LIMIT 1) AS reason
       FROM items i
       WHERE i.status = 'rejected' AND i.bench_of IS NULL
         AND i.id NOT IN (SELECT item_id FROM benchmark_items)
         AND i.id NOT IN (SELECT item_id FROM benchmark_sets)
         AND NOT EXISTS (SELECT 1 FROM items r WHERE r.retry_of = i.id)
       ORDER BY i.rowid`,
    )
    .all() as { id: string; rule_key: string; file: string; issue_keys: string; severity: string | null; reason: string | null }[];
  return rows.map((r) => ({
    id: r.id,
    ruleKey: r.rule_key,
    file: r.file,
    issueKeys: JSON.parse(r.issue_keys) as string[],
    severity: r.severity,
    previousReason: r.reason,
  }));
}

/** Gives live queued or claimed items that have no base commit yet (retries) the current target head. */
export function fillMissingBaseSha(ledger: Ledger, sha: string): number {
  return ledger.db
    .prepare("UPDATE items SET base_sha = ? WHERE base_sha IS NULL AND bench_of IS NULL AND status IN ('queued', 'claimed')")
    .run(sha).changes;
}

/** True when an item with this id exists. */
export function itemExists(ledger: Ledger, id: string): boolean {
  return ledger.db.prepare("SELECT 1 AS one FROM items WHERE id = ?").get(id) !== undefined;
}

/** Queued items of a rule that have no outcome and are not benchmark copies. */
export function listUnattemptedQueued(ledger: Ledger, ruleKey: string): string[] {
  const rows = ledger.db
    .prepare(
      `SELECT id FROM items
       WHERE status = 'queued' AND rule_key = ? AND bench_of IS NULL
         AND id NOT IN (SELECT item_id FROM outcomes)
       ORDER BY rowid`,
    )
    .all(ruleKey) as { id: string }[];
  return rows.map((r) => r.id);
}

/** True once the run has ended with exit code 0; a crashed or failed run may be re-run. */
export function runHasExited(ledger: Ledger, runId: string): boolean {
  return (
    ledger.db
      .prepare(
        "SELECT 1 AS one FROM events WHERE run_id = ? AND type = 'process_exited' AND detail = '{\"code\":0}' LIMIT 1",
      )
      .get(runId) !== undefined
  );
}

/** True when the attempt has any step row, the `memory` sub-step included. */
export function hasAttemptSteps(ledger: Ledger, itemId: string, attempt: number): boolean {
  return (
    ledger.db.prepare("SELECT 1 AS one FROM steps WHERE item_id = ? AND attempt = ? LIMIT 1").get(itemId, attempt) !==
    undefined
  );
}

export interface AttemptRef {
  itemId: string;
  attempt: number;
}

/**
 * Copies every step row of one attempt, the `memory` sub-step included, to another (item, attempt).
 * Rows the target already has are kept. `mapResult` may rewrite a step's result. Returns rows added.
 */
export function copyAttemptSteps(
  ledger: Ledger,
  from: AttemptRef,
  to: AttemptRef,
  mapResult: (step: string, result: Json | null) => Json | null = (_step, result) => result,
): number {
  const rows = ledger.db
    .prepare("SELECT * FROM steps WHERE item_id = ? AND attempt = ? ORDER BY rowid")
    .all(from.itemId, from.attempt) as RawStep[];
  const insert = ledger.db.prepare(
    `INSERT OR IGNORE INTO steps
       (item_id, attempt, step, status, interrupted_count, result, first_started_utc, finished_utc)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  let added = 0;
  for (const raw of rows) {
    const result = mapResult(raw.step, raw.result === null ? null : (JSON.parse(raw.result) as Json));
    added += insert.run(
      to.itemId,
      to.attempt,
      raw.step,
      raw.status,
      raw.interrupted_count,
      result === null ? null : JSON.stringify(result),
      raw.first_started_utc,
      raw.finished_utc,
    ).changes;
  }
  return added;
}

export function resetAttemptSteps(ledger: Ledger, itemId: string, attempt: number): void {
  ledger.db.prepare("DELETE FROM steps WHERE item_id = ? AND attempt = ?").run(itemId, attempt);
}

export function closedItemIds(ledger: Ledger, runId: string): string[] {
  const rows = ledger.db
    .prepare("SELECT id FROM items WHERE run_id = ? AND status IN ('kept', 'rejected') ORDER BY rowid")
    .all(runId) as { id: string }[];
  return rows.map((r) => r.id);
}

export function closedInRun(ledger: Ledger, runId: string): string[] {
  const rows = ledger.db
    .prepare(
      "SELECT DISTINCT item_id FROM events WHERE run_id = ? AND type = 'closeout' AND item_id IS NOT NULL ORDER BY id",
    )
    .all(runId) as { item_id: string }[];
  return rows.map((r) => r.item_id);
}

/**
 * The run that worked an outcome's attempt: the outcome's own run_id, else the run of that attempt's
 * latest item event, else the item's scout run (outcomes written without a run).
 */
const OUTCOME_RUN_SQL = `COALESCE(o.run_id,
  (SELECT e.run_id FROM events e
   WHERE e.item_id = o.item_id AND e.attempt = o.attempt AND e.run_id IS NOT NULL ORDER BY e.id DESC LIMIT 1),
  i.run_id)`;

/** Every piece of item work, one row per outcome and per item event, with the run that did it. */
const ITEM_WORK_SQL = `
  SELECT o.item_id AS itemId, o.attempt AS attempt, ${OUTCOME_RUN_SQL} AS runId, o.created_utc AS tsUtc, i.rowid AS itemRow
  FROM outcomes o JOIN items i ON i.id = o.item_id
  UNION ALL
  SELECT e.item_id, e.attempt, e.run_id, e.ts_utc, i.rowid
  FROM events e JOIN items i ON i.id = e.item_id
  WHERE e.run_id IS NOT NULL`;

export interface WorkedItem {
  itemId: string;
  runId: string;
}

const runParams = (runId: string | undefined): string[] => (runId === undefined ? [] : [runId]);

/**
 * Each (item, run) pair where the run worked the item (an attempt of 1 or more), by an outcome or an
 * item event; closeout-only touches (attempt 0) never count; first touched
 * first. Not the scout run: `items.run_id` only says which run found the item.
 */
export function listWorkedItems(ledger: Ledger, runId?: string): WorkedItem[] {
  return ledger.db
    .prepare(
      `SELECT w.itemId AS itemId, w.runId AS runId FROM (${ITEM_WORK_SQL}) w
       WHERE w.attempt >= 1 ${runId === undefined ? "" : "AND w.runId = ?"}
       GROUP BY w.itemId, w.runId ORDER BY COALESCE(MIN(w.tsUtc), ''), MIN(w.itemRow)`,
    )
    .all(...runParams(runId)) as WorkedItem[];
}

/** Ids of the items the run worked on, first touched first. */
export function itemsWorkedInRun(ledger: Ledger, runId: string): string[] {
  return listWorkedItems(ledger, runId).map((w) => w.itemId);
}

/** Attempts (1 and up) the run worked on: those with an outcome or an item event in it. */
export function attemptsWorkedInRun(ledger: Ledger, runId: string): AttemptRef[] {
  return ledger.db
    .prepare(
      `SELECT w.itemId AS itemId, w.attempt AS attempt FROM (${ITEM_WORK_SQL}) w
       WHERE w.runId = ? AND w.attempt >= 1 GROUP BY w.itemId, w.attempt ORDER BY MIN(w.itemRow), w.attempt`,
    )
    .all(runId) as AttemptRef[];
}

export interface AttemptResult {
  itemId: string;
  attempt: number;
  /** The run that worked this attempt. */
  runId: string;
  verdict: string;
  reasonCode: string | null;
  prNumber: number | null;
  linesChanged: number | null;
}

/** Outcomes of attempts 1 and up with the run that worked each, by item then attempt; only one run's when given. */
export function listAttemptResults(ledger: Ledger, runId?: string): AttemptResult[] {
  return ledger.db
    .prepare(
      `SELECT itemId, attempt, runId, verdict, reasonCode, prNumber, linesChanged FROM (
         SELECT o.item_id AS itemId, o.attempt AS attempt, ${OUTCOME_RUN_SQL} AS runId, o.verdict AS verdict,
           o.reason_code AS reasonCode, o.pr_number AS prNumber, o.lines_changed AS linesChanged, i.rowid AS itemRow
         FROM outcomes o JOIN items i ON i.id = o.item_id WHERE o.attempt >= 1)
       ${runId === undefined ? "" : "WHERE runId = ?"} ORDER BY itemRow, attempt`,
    )
    .all(...runParams(runId)) as AttemptResult[];
}

/** `listAttemptResults` per item id, attempts in order. */
export function attemptResultsByItem(ledger: Ledger, runId?: string): Map<string, AttemptResult[]> {
  const out = new Map<string, AttemptResult[]>();
  for (const a of listAttemptResults(ledger, runId)) {
    const list = out.get(a.itemId);
    if (list) list.push(a);
    else out.set(a.itemId, [a]);
  }
  return out;
}

export interface RunActivity {
  lastId: number;
  lastEventUtc: string;
  /** A process_started was recorded. */
  started: boolean;
  /** The latest process start was followed by a process_exited (or there was no start). */
  exited: boolean;
  exitUtc: string | null;
}

/** Per run with events: its last event, and whether its latest process start was followed by an exit. */
export function listRunActivity(ledger: Ledger, runId?: string): Map<string, RunActivity> {
  const rows = ledger.db
    .prepare(
      `SELECT run_id AS runId, MAX(id) AS lastId, MAX(ts_utc) AS lastEventUtc,
         MAX(CASE WHEN type = 'process_started' THEN id END) AS startId,
         MAX(CASE WHEN type = 'process_exited' THEN id END) AS exitId,
         MAX(CASE WHEN type = 'process_exited' THEN ts_utc END) AS exitUtc
       FROM events WHERE ${runId === undefined ? "run_id IS NOT NULL" : "run_id = ?"} GROUP BY run_id`,
    )
    .all(...runParams(runId)) as {
    runId: string;
    lastId: number;
    lastEventUtc: string;
    startId: number | null;
    exitId: number | null;
    exitUtc: string | null;
  }[];
  return new Map(
    rows.map((r) => {
      const exited = r.exitId !== null && (r.startId === null || r.exitId > r.startId);
      const activity = { lastId: r.lastId, lastEventUtc: r.lastEventUtc, started: r.startId !== null, exited, exitUtc: exited ? r.exitUtc : null };
      return [r.runId, activity];
    }),
  );
}

export function countQueued(ledger: Ledger): number {
  const row = ledger.db.prepare("SELECT COUNT(*) AS n FROM items WHERE status = 'queued' AND bench_of IS NULL AND id NOT IN (SELECT item_id FROM benchmark_items)").get() as {
    n: number;
  };
  return row.n;
}

export interface FixerState {
  runsUsed: number;
  stoppedReason: string | null;
}

export function getFixerState(ledger: Ledger, runId: string): FixerState {
  const row = ledger.db
    .prepare("SELECT runs_used, stopped_reason FROM fixer_state WHERE run_id = ?")
    .get(runId) as { runs_used: number; stopped_reason: string | null } | undefined;
  return { runsUsed: row?.runs_used ?? 0, stoppedReason: row?.stopped_reason ?? null };
}

export function fixerAvailable(ledger: Ledger, runId: string, runsPerNight: number): boolean {
  const state = getFixerState(ledger, runId);
  return state.stoppedReason === null && state.runsUsed < runsPerNight;
}

export function stopFixer(ledger: Ledger, runId: string, reason: string): void {
  ledger.db
    .prepare(
      `INSERT INTO fixer_state (run_id, runs_used, stopped_reason) VALUES (?, 0, ?)
       ON CONFLICT (run_id) DO UPDATE SET stopped_reason = excluded.stopped_reason`,
    )
    .run(runId, reason);
}

/**
 * Spends one Tirion launch and marks the step as started in a single transaction.
 * Returns false, changing nothing, when the budget is spent or the fixer is stopped.
 */
export function reserveFixerRun(
  ledger: Ledger,
  runId: string,
  key: StepKey,
  runsPerNight: number,
): boolean {
  const reserve = ledger.db.transaction((): boolean => {
    if (!fixerAvailable(ledger, runId, runsPerNight)) return false;
    incrementRunsUsed(ledger, runId);
    startStep(ledger, key);
    return true;
  });
  return reserve();
}

export function runningStepOf(ledger: Ledger, itemId: string): string | null {
  const row = ledger.db
    .prepare("SELECT step FROM steps WHERE item_id = ? AND status = 'running' ORDER BY rowid DESC LIMIT 1")
    .get(itemId) as { step: string } | undefined;
  return row?.step ?? null;
}

/** Time of the last event when the latest process_started has no later process_exited. */
export function unexitedStartLastEvent(ledger: Ledger): string | null {
  const started = ledger.db
    .prepare("SELECT id FROM events WHERE type = 'process_started' ORDER BY id DESC LIMIT 1")
    .get() as { id: number } | undefined;
  if (!started) return null;
  const exited = ledger.db
    .prepare("SELECT 1 AS one FROM events WHERE type = 'process_exited' AND id > ? LIMIT 1")
    .get(started.id);
  if (exited) return null;
  const last = ledger.db.prepare("SELECT ts_utc FROM events ORDER BY id DESC LIMIT 1").get() as {
    ts_utc: string;
  };
  return last.ts_utc;
}

export function incrementRunsUsed(ledger: Ledger, runId: string): number {
  ledger.db
    .prepare(
      `INSERT INTO fixer_state (run_id, runs_used) VALUES (?, 1)
       ON CONFLICT (run_id) DO UPDATE SET runs_used = runs_used + 1`,
    )
    .run(runId);
  const row = ledger.db.prepare("SELECT runs_used FROM fixer_state WHERE run_id = ?").get(runId) as {
    runs_used: number;
  };
  return row.runs_used;
}

export type AdaptationKind = "lessons" | "repair" | "prompt_hint";
export type AdaptationStatus = "candidate" | "adopted" | "rejected" | "retired";

export interface Adaptation {
  id: number;
  kind: AdaptationKind;
  name: string;
  params: Json | null;
  status: AdaptationStatus;
  evidenceLabel: string | null;
  verdict: string | null;
  effect: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  n: number | null;
  decidedUtc: string | null;
  note: string | null;
  createdUtc: string;
}

export type NewAdaptation = Omit<Adaptation, "id" | "createdUtc" | "decidedUtc">;

interface RawAdaptation {
  id: number;
  kind: AdaptationKind;
  name: string;
  params: string | null;
  status: AdaptationStatus;
  evidence_label: string | null;
  verdict: string | null;
  effect: number | null;
  ci_low: number | null;
  ci_high: number | null;
  n: number | null;
  decided_utc: string | null;
  note: string | null;
  created_utc: string;
}

function toAdaptation(r: RawAdaptation): Adaptation {
  return {
    id: r.id,
    kind: r.kind,
    name: r.name,
    params: r.params === null ? null : (JSON.parse(r.params) as Json),
    status: r.status,
    evidenceLabel: r.evidence_label,
    verdict: r.verdict,
    effect: r.effect,
    ciLow: r.ci_low,
    ciHigh: r.ci_high,
    n: r.n,
    decidedUtc: r.decided_utc,
    note: r.note,
    createdUtc: r.created_utc,
  };
}

/** The recorded adaptation for a kind and evidence label, or null. */
export function getAdaptation(ledger: Ledger, kind: AdaptationKind, label: string): Adaptation | null {
  const row = ledger.db
    .prepare("SELECT * FROM adaptations WHERE kind = ? AND evidence_label = ?")
    .get(kind, label) as RawAdaptation | undefined;
  return row ? toAdaptation(row) : null;
}

/** Records an adaptation decision and its `adaptation_decided` event; a repeat returns the recorded row unchanged. */
export function recordAdaptation(ledger: Ledger, a: NewAdaptation): { adaptation: Adaptation; created: boolean } {
  const now = ledger.now();
  const info = ledger.db
    .prepare(
      `INSERT OR IGNORE INTO adaptations
         (kind, name, params, status, evidence_label, verdict, effect, ci_low, ci_high, n, decided_utc, note, created_utc)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      a.kind,
      a.name,
      a.params === null ? null : JSON.stringify(a.params),
      a.status,
      a.evidenceLabel,
      a.verdict,
      a.effect,
      a.ciLow,
      a.ciHigh,
      a.n,
      now,
      a.note,
      now,
    );
  const row = ledger.db
    .prepare("SELECT * FROM adaptations WHERE kind = ? AND evidence_label IS ?")
    .get(a.kind, a.evidenceLabel) as RawAdaptation;
  const adaptation = toAdaptation(row);
  const created = info.changes > 0;
  if (created) {
    recordEvent(ledger, {
      type: "adaptation_decided",
      detail: { kind: a.kind, label: a.evidenceLabel, status: a.status, verdict: a.verdict, effect: a.effect, n: a.n },
    });
  }
  return { adaptation, created };
}

/** Every adaptation, newest first. */
export function listAdaptations(ledger: Ledger): Adaptation[] {
  const rows = ledger.db.prepare("SELECT * FROM adaptations ORDER BY id DESC").all() as RawAdaptation[];
  return rows.map(toAdaptation);
}

/** True when an adaptation of the kind is adopted. */
export function hasAdopted(ledger: Ledger, kind: AdaptationKind): boolean {
  return ledger.db.prepare("SELECT 1 AS one FROM adaptations WHERE kind = ? AND status = 'adopted' LIMIT 1").get(kind) !== undefined;
}
