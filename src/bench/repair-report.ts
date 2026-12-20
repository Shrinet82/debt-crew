import { clopperPearson, EXCLUDING_REASONS, type Interval } from "../memory/bench-stats.js";
import { FIRST_ATTEMPT } from "../crew/repair.js";
import type { Ledger } from "../ledger/db.js";
import { KEEP } from "../reasons.js";
import { benchRunId } from "./bench.js";
import { MISSING_COMMIT, readStoredCorpus, repairCopyId } from "./repair-replay.js";

export const REPAIR_ATTEMPT = FIRST_ATTEMPT + 1;

/** Attempt 2 reasons that say the run, not the fixer, failed: the replay is excluded. */
export const RUN_ERROR_REASONS: readonly string[] = [
  ...EXCLUDING_REASONS.filter((r) => r !== "WINDOW_END"),
  "INFRA_FAIL",
  "TIRION_FAILED",
  "FIXER_MISCONFIGURED",
  "BRANCH_DIVERGED",
];

export const RUN_ERROR = "run_error";
export const WINDOW_END = "window_end";

export type ReplayStatus = "repaired" | "not_repaired" | typeof RUN_ERROR | typeof WINDOW_END;

export interface ReplayOutcome {
  verdict: string;
  reason: string | null;
}

/**
 * How a replay counts, from its attempt 2 outcome. A replay without one ran out of window when the
 * run recorded a window end, else it crashed or stopped early.
 */
export function replayStatus(outcome: ReplayOutcome | null, windowEnded: boolean): ReplayStatus {
  if (outcome === null) return windowEnded ? WINDOW_END : RUN_ERROR;
  if (outcome.verdict === KEEP) return "repaired";
  if (outcome.reason === "WINDOW_END") return WINDOW_END;
  if (outcome.reason !== null && RUN_ERROR_REASONS.includes(outcome.reason)) return RUN_ERROR;
  return "not_repaired";
}

export interface ReplayRow {
  sourceItem: string;
  sourceReason: string;
  copyId: string;
  verdict: string | null;
  reason: string | null;
  status: ReplayStatus;
}

export interface RateLine {
  n: number;
  repaired: number;
  rate: number | null;
  interval: Interval | null;
}

/** Repaired share of the counted replays, with its exact 95% interval. */
export function rateOf(rows: readonly ReplayRow[]): RateLine {
  const counted = rows.filter((r) => r.status === "repaired" || r.status === "not_repaired");
  const n = counted.length;
  const repaired = counted.filter((r) => r.status === "repaired").length;
  return {
    n,
    repaired,
    rate: n === 0 ? null : repaired / n,
    interval: n === 0 ? null : clopperPearson(repaired, n),
  };
}

export interface ExcludedGroup {
  why: string;
  items: string[];
}

export interface RepairReport {
  label: string;
  corpus: number;
  limit: number | null;
  overall: RateLine;
  byReason: { reason: string; line: RateLine }[];
  excluded: ExcludedGroup[];
  rows: ReplayRow[];
}

function attempt2(ledger: Ledger, copy: string): ReplayOutcome | null {
  const row = ledger.db
    .prepare("SELECT verdict, reason_code FROM outcomes WHERE item_id = ? AND attempt = ?")
    .get(copy, REPAIR_ATTEMPT) as { verdict: string; reason_code: string | null } | undefined;
  return row ? { verdict: row.verdict, reason: row.reason_code } : null;
}

function hasEvent(ledger: Ledger, runId: string, type: string): boolean {
  return ledger.db.prepare("SELECT 1 AS one FROM events WHERE run_id = ? AND type = ? LIMIT 1").get(runId, type) !== undefined;
}

function readLimit(ledger: Ledger, runId: string): number | null {
  const row = ledger.db
    .prepare("SELECT detail FROM events WHERE run_id = ? AND type = 'bench_config' ORDER BY id LIMIT 1")
    .get(runId) as { detail: string | null } | undefined;
  const d = row?.detail ? (JSON.parse(row.detail) as { limit?: unknown }) : {};
  return typeof d.limit === "number" ? d.limit : null;
}

export function buildRepairReport(ledger: Ledger, label: string): RepairReport {
  const runId = benchRunId(label);
  const corpus = readStoredCorpus(ledger, label) ?? { sources: [], excluded: [] };
  const windowEnded = hasEvent(ledger, runId, "window_end");
  const rows: ReplayRow[] = corpus.sources.map((s) => {
    const copy = repairCopyId(s.itemId, label);
    const outcome = attempt2(ledger, copy);
    return {
      sourceItem: s.itemId,
      sourceReason: s.reason,
      copyId: copy,
      verdict: outcome?.verdict ?? null,
      reason: outcome?.reason ?? null,
      status: replayStatus(outcome, windowEnded),
    };
  });
  const reasons = [...new Set(rows.map((r) => r.sourceReason))].sort((a, b) => a.localeCompare(b));
  const group = (why: string, items: string[]): ExcludedGroup => ({ why, items });
  return {
    label,
    corpus: corpus.sources.length,
    limit: readLimit(ledger, runId),
    overall: rateOf(rows),
    byReason: reasons.map((reason) => ({ reason, line: rateOf(rows.filter((r) => r.sourceReason === reason)) })),
    excluded: [
      group(MISSING_COMMIT, corpus.excluded.filter((e) => e.why === MISSING_COMMIT).map((e) => e.itemId)),
      group(RUN_ERROR, rows.filter((r) => r.status === RUN_ERROR).map((r) => r.sourceItem)),
      group(WINDOW_END, rows.filter((r) => r.status === WINDOW_END).map((r) => r.sourceItem)),
    ],
    rows,
  };
}

const pct = (v: number): string => `${(v * 100).toFixed(1)}%`;

export function formatRate(line: RateLine): string {
  if (line.rate === null || line.interval === null) return "n/a";
  return `${pct(line.rate)} (95% Clopper-Pearson interval ${pct(line.interval.low)} to ${pct(line.interval.high)})`;
}

const EXCLUDED_NAMES: Readonly<Record<string, string>> = {
  [MISSING_COMMIT]: "missing commit",
  [RUN_ERROR]: "run errors",
  [WINDOW_END]: "window end",
};

function excludedLine(g: ExcludedGroup): string {
  const name = EXCLUDED_NAMES[g.why] ?? g.why;
  return g.items.length === 0 ? `- ${name}: 0` : `- ${name}: ${g.items.length} (${g.items.join(", ")})`;
}

export function formatRepairReport(report: RepairReport): string {
  const { overall } = report;
  const excludedTotal = report.excluded.reduce((a, g) => a + g.items.length, 0);
  const intervalCell = (l: RateLine): string =>
    l.interval === null ? "n/a" : `${pct(l.interval.low)} to ${pct(l.interval.high)}`;
  const lines = [
    `# Repair replay: ${report.label}`,
    "",
    `Corpus: ${report.corpus} failed first attempts${report.limit === null ? "" : ` (limit ${report.limit})`}`,
    "",
    `- Replayed: ${overall.n}`,
    `- Repaired (attempt 2 KEEP): ${overall.repaired}`,
    `- Repair rate: ${formatRate(overall)}`,
    "",
    "## By source reason",
    "",
    "| source reason | replayed | repaired | rate | 95% interval |",
    "| --- | --- | --- | --- | --- |",
    ...report.byReason.map(
      ({ reason, line }) =>
        `| ${reason} | ${line.n} | ${line.repaired} | ${line.rate === null ? "n/a" : pct(line.rate)} | ${intervalCell(line)} |`,
    ),
    "",
    `## Excluded sources (${excludedTotal})`,
    "",
    ...report.excluded.map(excludedLine),
    "",
    "## Replays",
    "",
    "| source item | source reason | attempt 2 verdict | attempt 2 reason |",
    "| --- | --- | --- | --- |",
    ...report.rows.map(
      (r) => `| ${r.sourceItem} | ${r.sourceReason} | ${r.verdict ?? "missing"} | ${r.reason ?? "-"} |`,
    ),
    "",
  ];
  return lines.join("\n");
}
