import { readFileSync } from "node:fs";
import Database from "better-sqlite3";

export type RunKind = "night" | "chaos" | "test" | "demo";
export type StepStatus = "pending" | "running" | "done" | "skipped" | "interrupted";
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface Ledger {
  readonly db: Database.Database;
  readonly now: () => string;
}

export interface OpenLedgerOptions {
  now?: () => string;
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
  return { db, now: options.now ?? defaultNow };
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
}

export function insertItem(ledger: Ledger, item: NewItem): void {
  ledger.db
    .prepare(
      `INSERT OR IGNORE INTO items (id, run_id, rule_key, file, issue_keys, base_sha)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      item.id,
      item.runId,
      item.ruleKey,
      item.file,
      JSON.stringify(item.issueKeys ?? []),
      item.baseSha ?? null,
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

export function recordEvent(ledger: Ledger, event: NewEvent): void {
  ledger.db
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
}

export function listEvents(ledger: Ledger, runId: string): LedgerEvent[] {
  const rows = ledger.db
    .prepare("SELECT * FROM events WHERE run_id = ? ORDER BY id")
    .all(runId) as {
    id: number;
    ts_utc: string;
    run_id: string | null;
    type: string;
    item_id: string | null;
    attempt: number | null;
    step: string | null;
    detail: string | null;
  }[];
  return rows.map((r) => ({
    id: r.id,
    tsUtc: r.ts_utc,
    runId: r.run_id,
    type: r.type,
    itemId: r.item_id,
    attempt: r.attempt,
    step: r.step,
    detail: r.detail === null ? null : (JSON.parse(r.detail) as Json),
  }));
}
