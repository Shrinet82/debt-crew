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

export function openLedger(path: string, options: OpenLedgerOptions = {}): Ledger {
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  const columns = db.prepare("PRAGMA table_info(items)").all() as { name: string }[];
  if (!columns.some((c) => c.name === "severity")) db.exec("ALTER TABLE items ADD COLUMN severity TEXT");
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
}

export function insertItem(ledger: Ledger, item: NewItem): void {
  ledger.db
    .prepare(
      `INSERT OR IGNORE INTO items (id, run_id, rule_key, file, issue_keys, base_sha, severity)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      item.id,
      item.runId,
      item.ruleKey,
      item.file,
      JSON.stringify(item.issueKeys ?? []),
      item.baseSha ?? null,
      item.severity ?? null,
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

export function listSteps(ledger: Ledger, itemId: string, attempt: number): StepRow[] {
  const rows = ledger.db
    .prepare("SELECT * FROM steps WHERE item_id = ? AND attempt = ? ORDER BY rowid")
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

export function recordOutcome(ledger: Ledger, outcome: Outcome): void {
  ledger.db
    .prepare(
      `INSERT INTO outcomes (item_id, attempt, verdict, reason_code, human_decision)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (item_id, attempt) DO NOTHING`,
    )
    .run(
      outcome.itemId,
      outcome.attempt,
      outcome.verdict,
      outcome.reasonCode ?? null,
      outcome.humanDecision ?? null,
    );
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

export function nextItem(ledger: Ledger): ItemRow | undefined {
  const raw = ledger.db
    .prepare(
      `SELECT * FROM items WHERE status IN ('claimed', 'queued')
       ORDER BY (status = 'claimed') DESC, rowid LIMIT 1`,
    )
    .get() as RawItem | undefined;
  return raw ? toItemRow(raw) : undefined;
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

export function countQueued(ledger: Ledger): number {
  const row = ledger.db.prepare("SELECT COUNT(*) AS n FROM items WHERE status = 'queued'").get() as {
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
