import {
  attemptResultsByItem,
  attemptsWorkedInRun,
  getFixerState,
  getItem,
  getStep,
  itemsWorkedInRun,
  listEvents,
  listRunActivity,
  type AttemptResult,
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

/** A retry of an earlier rejection the run worked on, with the original's reason and the new verdict. */
export interface RetryResult {
  itemId: string;
  retryOf: string;
  /** The original's reason code, or null when none was recorded. */
  previousReason: string | null;
  kept: boolean;
  /** The retry's own reason code when it was not kept. */
  reason: string | null;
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
  /** `ended_utc`, else the time the run's last process exited. */
  endedIst: string | null;
  exitedCleanly: boolean;
  /** The run's latest process start has no later exit and the crew is not down. */
  stillGoing: boolean;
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
  /** Retries of earlier failures the run worked on. */
  retries: RetryResult[];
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
  /** Present only when the run was configured to wait between issues. */
  paced?: { minutes: number; waits: number };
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

interface ItemTally {
  tried: number;
  kept: number;
  rejected: number;
  repaired: number;
  reasons: Map<string, number>;
  keptPrs: KeptPr[];
  retries: RetryResult[];
  outcomes: AttemptResult[];
}

/**
 * Live items the run worked on, each judged by its last attempt with an outcome in this run.
 * An item with no outcome in the run (in progress, or cut by the window end) is not counted as tried.
 */
function tallyRunItems(ledger: Ledger, runId: string, repo: string): ItemTally {
  const t: ItemTally = { tried: 0, kept: 0, rejected: 0, repaired: 0, reasons: new Map(), keptPrs: [], retries: [], outcomes: [] };
  const byItem = attemptResultsByItem(ledger, runId);
  let everyAttempt: ReturnType<typeof attemptResultsByItem> | undefined;
  for (const itemId of itemsWorkedInRun(ledger, runId)) {
    const outcomes = byItem.get(itemId);
    if (!outcomes || getItem(ledger, itemId)?.benchOf !== null) continue;
    t.tried++;
    t.outcomes.push(...outcomes);
    const last = outcomes.at(-1)!;
    const retryOf = getItem(ledger, itemId)?.retryOf ?? null;
    if (retryOf !== null) {
      everyAttempt ??= attemptResultsByItem(ledger);
      t.retries.push({
        itemId,
        retryOf,
        previousReason: everyAttempt.get(retryOf)?.at(-1)?.reasonCode ?? null,
        kept: last.verdict === KEEP,
        reason: last.verdict === KEEP ? null : (last.reasonCode ?? null),
      });
    }
    if (last.verdict === KEEP) {
      t.kept++;
      if (last.attempt > 1) t.repaired++;
      const pr = ledger.db
        .prepare(
          "SELECT pr_number FROM outcomes WHERE item_id = ? AND attempt <= ? AND pr_number IS NOT NULL ORDER BY attempt DESC",
        )
        .get(itemId, last.attempt) as { pr_number: number } | undefined;
      if (pr) t.keptPrs.push({ itemId, prNumber: pr.pr_number, url: `https://github.com/${repo}/pull/${pr.pr_number}` });
    } else {
      t.rejected++;
      const code = last.reasonCode ?? "UNKNOWN";
      t.reasons.set(code, (t.reasons.get(code) ?? 0) + 1);
    }
  }
  return t;
}

function pacedFacts(events: LedgerEvent[]): { paced?: { minutes: number; waits: number } } {
  const on = events.some((e) => e.type === "process_started" && num(obj(e.detail).minutesBetweenItems) > 0);
  const waits = events.filter((e) => e.type === "paced_wait");
  const total = waits.reduce((sum, e) => sum + num(obj(e.detail).minutes), 0);
  return on || waits.length > 0 ? { paced: { minutes: Math.round(total * 10) / 10, waits: waits.length } } : {};
}

/** Seconds the fixer step took over the attempts the run worked on. */
function fixerSeconds(ledger: Ledger, runId: string): number {
  let ms = 0;
  for (const a of attemptsWorkedInRun(ledger, runId)) {
    const s = getStep(ledger, { itemId: a.itemId, attempt: a.attempt, step: "fixed" });
    if (s?.firstStartedUtc && s.finishedUtc) ms += Math.max(0, Date.parse(s.finishedUtc) - Date.parse(s.firstStartedUtc));
  }
  return Math.round(ms / 1000);
}

export function buildFacts(ledger: Ledger, runId: string, repo: string, nowIso?: string): ReportFacts {
  const run = ledger.db.prepare("SELECT kind, started_utc, ended_utc FROM runs WHERE run_id = ?").get(runId) as
    | { kind: string; started_utc: string; ended_utc: string | null }
    | undefined;
  if (!run) throw new Error(`unknown run: ${runId}`);
  const events = listEvents(ledger, runId);
  const nowMs = Date.parse(nowIso ?? ledger.now());
  const { tried, kept, rejected, repaired, reasons, keptPrs, retries, outcomes } = tallyRunItems(ledger, runId, repo);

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

  const lastStart = events.findLast((e) => e.type === "process_started");
  const exitedCleanly = events.some(
    (e) => e.type === "process_exited" && (lastStart === undefined || e.id > lastStart.id) && num(obj(e.detail).code) === 0,
  );
  const downSince = crewDownSince(events, nowMs);
  const activity = listRunActivity(ledger, runId).get(runId);
  const ended = run.ended_utc ?? activity?.exitUtc ?? null;

  return {
    runId,
    kind: run.kind,
    startedIst: toIst(run.started_utc),
    endedIst: ended ? toIst(ended) : null,
    exitedCleanly,
    stillGoing: ended === null && activity?.started === true && !activity.exited && downSince === null,
    itemsTried: tried,
    itemsKept: kept,
    itemsRejected: rejected,
    itemsRepaired: repaired,
    attemptReasons: groupAttemptReasons(outcomes),
    keptPercent: tried === 0 ? null : `${Math.round((kept / tried) * 100)}%`,
    rejectedReasons: [...reasons].map(([code, count]) => ({
      code,
      sentence: (REASONS as Record<string, { sentence: string }>)[code]?.sentence ?? "No reason was recorded.",
      count,
    })),
    keptPrs,
    retries,
    pauses: events
      .filter((e) => e.type === "rule_paused")
      .map((e) => ({ ruleKey: String(obj(e.detail).ruleKey ?? obj(e.detail).rule ?? "") })),
    resumes: events.filter((e) => e.type === "resumed").length,
    stoppedBetween: events.filter((e) => e.type === "stopped_between").length,
    needsYou: events.filter((e) => e.type === "needs_you").map((e) => (typeof e.detail === "string" ? e.detail : "")),
    tirionRuns: Math.max(tirionRuns, state.runsUsed),
    tirionSeconds: fixerSeconds(ledger, runId),
    tirionTokens: tirionTokenSum,
    bedrockCalls,
    bedrockTokens,
    bedrockCostUsd: Math.round(bedrockCost * 1e6) / 1e6,
    memorySnapshotRows: memoryRows,
    memoryExamplesShown: examples,
    humanDecisions: events.filter((e) => e.type === "human_decision").length,
    downSinceIst: downSince === null ? null : toIst(downSince),
    ...pacedFacts(events),
  };
}
