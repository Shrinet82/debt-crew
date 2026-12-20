import {
  getFixerState,
  listEvents,
  listOutcomes,
  type Json,
  type Ledger,
  type LedgerEvent,
  type Outcome,
} from "../ledger/db.js";
import { KEEP, REASONS } from "../reasons.js";
import { toIst } from "../runlog.js";

export const DOWN_AFTER_MS = 90_000;

export interface RejectedReason {
  code: string;
  sentence: string;
  count: number;
}

export interface KeptPr {
  itemId: string;
  prNumber: number;
  url: string;
}

export interface ReasonCount {
  code: string;
  count: number;
}

export interface AttemptReasons {
  attempt: number;
  reasons: ReasonCount[];
}

/** Outcome codes per attempt number (KEEP for a kept attempt), attempts in order, codes by first seen. */
export function groupAttemptReasons(outcomes: readonly Pick<Outcome, "attempt" | "verdict" | "reasonCode">[]): AttemptReasons[] {
  const byAttempt = new Map<number, Map<string, number>>();
  for (const o of outcomes) {
    if (o.attempt < 1) continue;
    const code = o.verdict === KEEP ? KEEP : (o.reasonCode ?? "UNKNOWN");
    const counts = byAttempt.get(o.attempt) ?? new Map<string, number>();
    counts.set(code, (counts.get(code) ?? 0) + 1);
    byAttempt.set(o.attempt, counts);
  }
  return [...byAttempt]
    .sort(([a], [b]) => a - b)
    .map(([attempt, counts]) => ({ attempt, reasons: [...counts].map(([code, count]) => ({ code, count })) }));
}

export interface ReportFacts {
  runId: string;
  kind: string;
  startedIst: string;
  endedIst: string | null;
  exitedCleanly: boolean;
  itemsTried: number;
  itemsKept: number;
  itemsRejected: number;
  /** Items kept after at least one repair round. */
  itemsRepaired: number;
  /** Outcome codes of every attempt, per attempt number. */
  attemptReasons: AttemptReasons[];
  keptPercent: string | null;
  rejectedReasons: RejectedReason[];
  keptPrs: KeptPr[];
  pauses: { ruleKey: string }[];
  resumes: number;
  stoppedBetween: number;
  needsYou: string[];
  tirionRuns: number;
  tirionSeconds: number;
  tirionTokens: number;
  bedrockCalls: number;
  bedrockTokens: number;
  bedrockCostUsd: number;
  memorySnapshotRows: number | null;
  memoryExamplesShown: number;
  humanDecisions: number;
  downSinceIst: string | null;
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const obj = (v: Json | null | undefined): Record<string, Json> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? v : {};

function tirionTokens(usage: Json | null): number {
  const u = obj(usage);
  const total = num(u.total_tokens ?? u.totalTokens);
  if (total > 0) return total;
  return (
    num(u.input_tokens ?? u.inputTokens) +
    num(u.output_tokens ?? u.outputTokens) +
    num(u.cache_read_tokens ?? u.cacheReadTokens) +
    num(u.cache_write_tokens ?? u.cacheWriteTokens)
  );
}

function crewDownSince(events: LedgerEvent[], nowMs: number): string | null {
  const lastStart = events.findLast((e) => e.type === "process_started");
  if (!lastStart) return null;
  const exited = events.some((e) => e.type === "process_exited" && e.id > lastStart.id);
  if (exited) return null;
  const beat = events.findLast((e) => e.type === "heartbeat");
  const beatTs = beat && beat.id > lastStart.id ? beat.tsUtc : lastStart.tsUtc;
  const beatMs = Date.parse(beatTs);
  if (Number.isNaN(beatMs) || nowMs - beatMs <= DOWN_AFTER_MS) return null;
  return beatTs;
}

export function buildFacts(ledger: Ledger, runId: string, repo: string, nowIso?: string): ReportFacts {
  const run = ledger.db.prepare("SELECT kind, started_utc, ended_utc FROM runs WHERE run_id = ?").get(runId) as
    | { kind: string; started_utc: string; ended_utc: string | null }
    | undefined;
  if (!run) throw new Error(`unknown run: ${runId}`);
  const events = listEvents(ledger, runId);
  const nowMs = Date.parse(nowIso ?? ledger.now());

  const items = ledger.db
    .prepare("SELECT id, status FROM items WHERE run_id = ? AND bench_of IS NULL ORDER BY rowid")
    .all(runId) as { id: string; status: string }[];
  let kept = 0;
  let rejected = 0;
  let tried = 0;
  let repaired = 0;
  const reasons = new Map<string, number>();
  const keptPrs: KeptPr[] = [];
  const allOutcomes: Outcome[] = [];
  for (const item of items) {
    const outcomes = listOutcomes(ledger, item.id);
    if (outcomes.length === 0) continue;
    tried++;
    allOutcomes.push(...outcomes);
    const last = outcomes[outcomes.length - 1]!;
    if (item.status === "kept" || (item.status !== "rejected" && last.verdict === KEEP)) {
      kept++;
      if (last.attempt > 1) repaired++;
      const pr = ledger.db
        .prepare("SELECT pr_number FROM outcomes WHERE item_id = ? AND pr_number IS NOT NULL ORDER BY attempt DESC")
        .get(item.id) as { pr_number: number } | undefined;
      if (pr) keptPrs.push({ itemId: item.id, prNumber: pr.pr_number, url: `https://github.com/${repo}/pull/${pr.pr_number}` });
    } else if (item.status === "rejected") {
      rejected++;
      const code = last.reasonCode ?? "UNKNOWN";
      reasons.set(code, (reasons.get(code) ?? 0) + 1);
    }
  }

  let tirionRuns = 0;
  let tirionTokenSum = 0;
  let bedrockCalls = 0;
  let bedrockTokens = 0;
  let bedrockCost = 0;
  let memoryRows: number | null = null;
  let examples = 0;
  for (const e of events) {
    const d = obj(e.detail);
    if (e.type === "model_usage") {
      tirionRuns++;
      tirionTokenSum += tirionTokens(e.detail);
    } else if (["dispatcher_order", "dispatcher_fallback", "report_summary"].includes(e.type)) {
      const tokens = num(d.inputTokens) + num(d.outputTokens);
      if (e.type !== "report_summary" || tokens > 0 || d.called === true) bedrockCalls++;
      bedrockTokens += tokens;
      bedrockCost += num(d.costUsd);
    } else if (e.type === "memory_snapshot") {
      memoryRows = num(d.rows);
    } else if (e.type === "memory_retrieved") {
      examples += Array.isArray(d.examples) ? d.examples.length : 0;
    }
  }
  const state = getFixerState(ledger, runId);
  const seconds = ledger.db
    .prepare(
      `SELECT first_started_utc AS s, finished_utc AS f FROM steps
       WHERE step = 'fixed' AND item_id IN (SELECT id FROM items WHERE run_id = ?)
         AND finished_utc IS NOT NULL AND first_started_utc IS NOT NULL`,
    )
    .all(runId) as { s: string; f: string }[];
  const tirionSeconds = Math.round(
    seconds.reduce((acc, r) => acc + Math.max(0, Date.parse(r.f) - Date.parse(r.s)), 0) / 1000,
  );

  const lastStart = events.findLast((e) => e.type === "process_started");
  const exitedCleanly = events.some(
    (e) => e.type === "process_exited" && (lastStart === undefined || e.id > lastStart.id) && num(obj(e.detail).code) === 0,
  );
  const downSince = crewDownSince(events, nowMs);

  return {
    runId,
    kind: run.kind,
    startedIst: toIst(run.started_utc),
    endedIst: run.ended_utc ? toIst(run.ended_utc) : null,
    exitedCleanly,
    itemsTried: tried,
    itemsKept: kept,
    itemsRejected: rejected,
    itemsRepaired: repaired,
    attemptReasons: groupAttemptReasons(allOutcomes),
    keptPercent: tried === 0 ? null : `${Math.round((kept / tried) * 100)}%`,
    rejectedReasons: [...reasons].map(([code, count]) => ({
      code,
      sentence: (REASONS as Record<string, { sentence: string }>)[code]?.sentence ?? "No reason was recorded.",
      count,
    })),
    keptPrs,
    pauses: events
      .filter((e) => e.type === "rule_paused")
      .map((e) => ({ ruleKey: String(obj(e.detail).ruleKey ?? obj(e.detail).rule ?? "") })),
    resumes: events.filter((e) => e.type === "resumed").length,
    stoppedBetween: events.filter((e) => e.type === "stopped_between").length,
    needsYou: events.filter((e) => e.type === "needs_you").map((e) => (typeof e.detail === "string" ? e.detail : "")),
    tirionRuns: Math.max(tirionRuns, state.runsUsed),
    tirionSeconds,
    tirionTokens: tirionTokenSum,
    bedrockCalls,
    bedrockTokens,
    bedrockCostUsd: Math.round(bedrockCost * 1e6) / 1e6,
    memorySnapshotRows: memoryRows,
    memoryExamplesShown: examples,
    humanDecisions: events.filter((e) => e.type === "human_decision").length,
    downSinceIst: downSince === null ? null : toIst(downSince),
  };
}
