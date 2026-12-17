import { listEvents, recordEvent, type Ledger } from "../ledger/db.js";
import { KEEP, REASONS } from "../reasons.js";

export const PAUSE_MS = 60 * 60_000;
const STREAK = 3;

export interface PausedRule {
  ruleKey: string;
  until: string;
}

interface Row {
  rule_key: string;
  verdict: string;
  reason_code: string | null;
  created_utc: string;
}

function counts(reason: string | null): boolean {
  if (reason === null || !Object.hasOwn(REASONS, reason)) return false;
  return REASONS[reason as keyof typeof REASONS].countsTowardPause;
}

/** Rules whose last three counting outcomes in this run were all rejections, newest within the hour. */
export function pausedRules(ledger: Ledger, runId: string, now: Date): PausedRule[] {
  const rows = ledger.db
    .prepare(
      `SELECT o.rule_key, o.verdict, o.reason_code, o.created_utc FROM outcomes o
       WHERE o.run_id = ? AND o.rule_key IS NOT NULL AND o.created_utc IS NOT NULL
         AND o.attempt = (SELECT MAX(attempt) FROM outcomes WHERE item_id = o.item_id)
       ORDER BY o.created_utc DESC, o.rowid DESC`,
    )
    .all(runId) as Row[];
  const byRule = new Map<string, Row[]>();
  for (const row of rows) {
    if (row.verdict !== KEEP && !counts(row.reason_code)) continue;
    const list = byRule.get(row.rule_key) ?? [];
    if (list.length < STREAK) list.push(row);
    byRule.set(row.rule_key, list);
  }
  const result: PausedRule[] = [];
  for (const [ruleKey, list] of byRule) {
    if (list.length < STREAK || list.some((r) => r.verdict === KEEP)) continue;
    const newest = Date.parse((list[0] as Row).created_utc);
    if (Number.isNaN(newest) || now.getTime() - newest >= PAUSE_MS) continue;
    result.push({ ruleKey, until: new Date(newest + PAUSE_MS).toISOString() });
  }
  return result;
}

/** Same as pausedRules, and writes one rule_paused event per pause. */
export function checkPausedRules(ledger: Ledger, runId: string, now: Date): PausedRule[] {
  const paused = pausedRules(ledger, runId, now);
  if (paused.length === 0) return paused;
  const seen = new Set<string>();
  for (const e of listEvents(ledger, runId)) {
    if (e.type !== "rule_paused" || typeof e.detail !== "object" || e.detail === null) continue;
    const d = e.detail as Record<string, unknown>;
    seen.add(`${String(d.ruleKey)}|${String(d.until)}`);
  }
  for (const p of paused) {
    if (seen.has(`${p.ruleKey}|${p.until}`)) continue;
    recordEvent(ledger, { runId, type: "rule_paused", detail: { ruleKey: p.ruleKey, until: p.until } });
  }
  return paused;
}
