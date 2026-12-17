import type { Ledger } from "../ledger/db.js";
import { KEEP } from "../reasons.js";

export interface RuleRecord {
  kept: number;
  rejected: number;
  merged: number;
  closed: number;
  lastReasons: string[];
}

interface FinalRow {
  verdict: string;
  reason_code: string | null;
  human_decision: string | null;
}

const LAST_REASONS = 3;

/** Counts over the final outcome (highest attempt) of each item of the rule in night and test runs. */
export function ruleRecord(ledger: Ledger, ruleKey: string): RuleRecord {
  const rows = ledger.db
    .prepare(
      `SELECT o.verdict, o.reason_code, o.human_decision FROM outcomes o
       WHERE o.rule_key = ? AND (o.run_id LIKE 'night-%' OR o.run_id LIKE 'test-%')
         AND o.item_id NOT IN (SELECT id FROM items WHERE bench_of IS NOT NULL)
         AND o.attempt = (SELECT MAX(attempt) FROM outcomes WHERE item_id = o.item_id)
       ORDER BY o.created_utc DESC, o.rowid DESC`,
    )
    .all(ruleKey) as FinalRow[];
  const record: RuleRecord = { kept: 0, rejected: 0, merged: 0, closed: 0, lastReasons: [] };
  for (const row of rows) {
    if (row.verdict === KEEP) record.kept++;
    else {
      record.rejected++;
      if (row.reason_code !== null && record.lastReasons.length < LAST_REASONS) {
        record.lastReasons.push(row.reason_code);
      }
    }
    if (row.human_decision === "merged") record.merged++;
    if (row.human_decision === "closed") record.closed++;
  }
  return record;
}
