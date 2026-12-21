import { attemptResultsByItem, listSetItems, type Ledger } from "../ledger/db.js";
import { KEEP } from "../reasons.js";
import type { ChatTotals } from "./chat-usage.js";
import {
  addUsage,
  EMPTY_USAGE,
  groupOfKind,
  itemMetrics,
  listItemResults,
  listRunItemResults,
  metricsKey,
  parseModelUsage,
  prUrl,
  rate,
  scopeKinds,
  tally,
  tokensOf,
  type ItemMetrics,
  type ItemResult,
  type RunRow,
  type Scope,
  type UsageTotals,
} from "./data.js";
import { runIdsInRange } from "./data.js";
import type { DateRange } from "./range.js";

export type AgentName = "fixer" | "dispatcher" | "reporter" | "lessons" | "chat";

export interface AgentUsage extends UsageTotals {
  agent: AgentName;
  label: string;
  /** False when the agent's calls are not in the ledger at all. */
  recorded: boolean;
  /** Models seen in its events. */
  models: string[];
  note: string | null;
}

export interface RunUsage {
  runId: string;
  kind: string;
  group: RunRow["group"];
  startedUtc: string;
  /** Every agent's calls attributed to the run. */
  usage: UsageTotals;
  /** The fixer's calls alone. */
  fixer: UsageTotals;
  kept: number;
  costPerKeptFix: number | null;
  /** `fixer_state.runs_used`, or null when the run has no row. */
  runsUsed: number | null;
  /** The fixer launches the run could spend, where the ledger says (bench runs); null otherwise. */
  budget: number | null;
}

export interface AttemptTokens {
  itemId: string;
  runId: string;
  attempt: number;
  tokens: number;
  /** The attempt's own verdict, or null when it has no outcome. */
  verdict: string | null;
}

export interface Spender extends ItemResult {
  prUrl: string | null;
  metrics: ItemMetrics;
}

export interface UsageSummary {
  tokens: number;
  costUsd: number;
  subscriptionCoveredUsd: number;
  /** Billing kinds of the fixer's providers, such as "subscription". */
  billing: string[];
  keptFixes: number;
  costPerKeptFix: number | null;
  attempts: number;
  tokensPerAttemptMean: number | null;
  tokensPerAttemptP90: number | null;
  /** Cached input over all input. */
  cacheShare: number | null;
}

export interface Usage {
  scope: Scope;
  summary: UsageSummary;
  /** The chat's own totals, all time (never part of the summary); null when the chat usage log is not available. */
  chat: ChatTotals | null;
  agents: AgentUsage[];
  /** Oldest first. */
  runs: RunUsage[];
  /** Fixer tokens per attempt. */
  attempts: AttemptTokens[];
  /** Tried items, most tokens first. */
  spenders: Spender[];
}

const USAGE_TYPES = ["model_usage", "dispatcher_order", "dispatcher_fallback", "report_summary", "lesson_distilled", "lesson_failed"] as const;

const AGENT_OF: Readonly<Record<string, AgentName>> = {
  model_usage: "fixer",
  dispatcher_order: "dispatcher",
  dispatcher_fallback: "dispatcher",
  report_summary: "reporter",
  lesson_distilled: "lessons",
  lesson_failed: "lessons",
};

const AGENTS: readonly { agent: AgentName; label: string }[] = [
  { agent: "fixer", label: "Fixer" },
  { agent: "dispatcher", label: "Dispatcher" },
  { agent: "reporter", label: "Reporter" },
  { agent: "lessons", label: "Lessons distiller" },
  { agent: "chat", label: "Chat" },
];

const CHAT_NOTE = "not recorded: the chat usage log is not available";

interface UsageEvent {
  runId: string;
  type: string;
  itemId: string | null;
  attempt: number | null;
  detail: string | null;
}

/** A parsed usage event: whose call it was, what it used, and the model. */
export interface AgentCall {
  agent: AgentName;
  usage: UsageTotals;
  model: string | null;
  billing: string | null;
}

const record = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const n0 = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function readDetail(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** True when a dispatcher, reporter or distiller event stands for a model call (as the morning report counts them). */
function isCall(type: string, d: Record<string, unknown>): boolean {
  if (type === "report_summary") return n0(d.inputTokens) + n0(d.outputTokens) > 0 || d.called === true;
  if (type === "lesson_failed") return "inputTokens" in d;
  return true;
}

/** The agent call an event records, or null when it records none. */
export function agentCall(type: string, detail: unknown): AgentCall | null {
  const agent = AGENT_OF[type];
  if (agent === undefined) return null;
  if (agent === "fixer") {
    const u = parseModelUsage(detail);
    return { agent, usage: u, model: u.model, billing: u.billing };
  }
  const d = record(detail);
  if (!isCall(type, d)) return null;
  const usage = { ...EMPTY_USAGE, calls: 1, inputTokens: n0(d.inputTokens), outputTokens: n0(d.outputTokens), costUsd: n0(d.costUsd) };
  return { agent, usage, model: typeof d.model === "string" ? d.model : null, billing: null };
}

function readEvents(ledger: Ledger, kinds: readonly string[]): UsageEvent[] {
  const types = USAGE_TYPES.map(() => "?").join(", ");
  const runKinds = kinds.map(() => "?").join(", ");
  return ledger.db
    .prepare(
      `SELECT e.run_id AS runId, e.type, e.item_id AS itemId, e.attempt, e.detail FROM events e JOIN runs r ON r.run_id = e.run_id
       WHERE e.type IN (${types}) AND r.kind IN (${runKinds}) ORDER BY e.id`,
    )
    .all(...USAGE_TYPES, ...kinds) as UsageEvent[];
}

const unique = (values: readonly (string | null)[]): string[] => [...new Set(values.filter((v): v is string => v !== null))];

function chatRow(label: string, chat: ChatTotals | null): AgentUsage {
  const sum = chat === null ? EMPTY_USAGE : { ...EMPTY_USAGE, calls: chat.calls, inputTokens: chat.inputTokens, outputTokens: chat.outputTokens, costUsd: chat.costUsd };
  return { agent: "chat", label, recorded: chat !== null, models: chat?.models ?? [], note: chat === null ? CHAT_NOTE : null, ...sum };
}

function agentRows(calls: readonly AgentCall[], chat: ChatTotals | null): AgentUsage[] {
  return AGENTS.map(({ agent, label }) => {
    if (agent === "chat") return chatRow(label, chat);
    const mine = calls.filter((c) => c.agent === agent);
    const sum = mine.reduce<UsageTotals>((s, c) => addUsage(s, c.usage), EMPTY_USAGE);
    return { agent, label, recorded: true, models: unique(mine.map((c) => c.model)), note: null, ...sum };
  });
}

/** The nearest-rank percentile of the values, or null when there are none. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))] ?? null;
}

const mean = (values: readonly number[]): number | null => (values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length);

interface BenchConfig {
  kind?: unknown;
  sources?: unknown;
  set?: unknown;
  repair?: unknown;
}

/**
 * The fixer launches a bench run could spend, as the bench commands set them: two per source for a repair
 * replay, two per item and round for a with/without run. Null for other runs: the ledger does not say.
 */
export function runBudget(ledger: Ledger, runId: string): number | null {
  const row = ledger.db.prepare("SELECT detail FROM events WHERE run_id = ? AND type = 'bench_config' ORDER BY id LIMIT 1").get(runId) as
    | { detail: string | null }
    | undefined;
  const cfg = record(readDetail(row?.detail ?? null)) as BenchConfig;
  if (cfg.kind === "repair" && Array.isArray(cfg.sources)) return 2 * cfg.sources.length;
  if (typeof cfg.set === "string" && typeof cfg.repair === "number") return 2 * listSetItems(ledger, cfg.set).length * (1 + cfg.repair);
  return null;
}

interface RawRun {
  runId: string;
  kind: string;
  startedUtc: string;
  runsUsed: number | null;
}

function runRows(ledger: Ledger, kinds: readonly string[], events: readonly (UsageEvent & { call: AgentCall })[], results: readonly ItemResult[]): RunUsage[] {
  const runs = ledger.db
    .prepare(
      `SELECT r.run_id AS runId, r.kind, r.started_utc AS startedUtc, f.runs_used AS runsUsed FROM runs r
       LEFT JOIN fixer_state f ON f.run_id = r.run_id WHERE r.kind IN (${kinds.map(() => "?").join(", ")}) ORDER BY r.started_utc, r.rowid`,
    )
    .all(...kinds) as RawRun[];
  return runs.map((r) => {
    const mine = events.filter((e) => e.runId === r.runId);
    const usage = mine.reduce<UsageTotals>((s, e) => addUsage(s, e.call.usage), EMPTY_USAGE);
    const fixer = mine.filter((e) => e.call.agent === "fixer").reduce<UsageTotals>((s, e) => addUsage(s, e.call.usage), EMPTY_USAGE);
    const kept = tally(results.filter((x) => x.runId === r.runId)).kept;
    return {
      runId: r.runId,
      kind: r.kind,
      group: groupOfKind(r.kind),
      startedUtc: r.startedUtc,
      usage,
      fixer,
      kept,
      costPerKeptFix: kept === 0 ? null : usage.costUsd / kept,
      runsUsed: r.runsUsed,
      budget: runBudget(ledger, r.runId),
    };
  });
}

function attemptRows(ledger: Ledger, events: readonly (UsageEvent & { call: AgentCall })[]): AttemptTokens[] {
  const verdicts = new Map<string, string>();
  for (const list of attemptResultsByItem(ledger).values()) for (const a of list) verdicts.set(`${a.itemId}\n${a.attempt}`, a.verdict);
  const out = new Map<string, AttemptTokens>();
  for (const e of events) {
    if (e.call.agent !== "fixer" || e.itemId === null || e.attempt === null) continue;
    const key = `${e.runId}\n${e.itemId}\n${e.attempt}`;
    const row = out.get(key) ?? { itemId: e.itemId, runId: e.runId, attempt: e.attempt, tokens: 0, verdict: verdicts.get(`${e.itemId}\n${e.attempt}`) ?? null };
    row.tokens += tokensOf(e.call.usage);
    out.set(key, row);
  }
  return [...out.values()];
}

function spenderRows(ledger: Ledger, results: readonly ItemResult[], repo: string | null): Spender[] {
  const tried = results.filter((r) => r.attempts > 0);
  const metrics = itemMetrics(ledger, tried);
  return tried
    .flatMap((r) => {
      const m = metrics.get(metricsKey(r.runId, r.id));
      return m === undefined ? [] : [{ ...r, prUrl: r.prNumber === null ? null : prUrl(repo, r.prNumber), metrics: m }];
    })
    .sort((a, b) => b.metrics.tokens - a.metrics.tokens || a.id.localeCompare(b.id));
}

/**
 * Token use and estimated cost per agent, run, attempt and item, from the ledger; live runs only unless scope is "all".
 * `chat` is the chat usage log's totals (all time, whatever the scope), shown in the Chat row and kept out of the summary.
 */
export function buildUsage(ledger: Ledger, repo: string | null, scope: Scope = "live", chat: ChatTotals | null = null, range?: DateRange): Usage {
  const kinds = scopeKinds(scope);
  const ids = runIdsInRange(ledger, range);
  const events = readEvents(ledger, kinds).filter((e) => ids === null || ids.has(e.runId)).flatMap((e) => {
    const call = agentCall(e.type, readDetail(e.detail));
    return call === null ? [] : [{ ...e, call }];
  });
  const calls = events.map((e) => e.call);
  const agents = agentRows(calls, chat);
  const total = calls.reduce<UsageTotals>((s, c) => addUsage(s, c.usage), EMPTY_USAGE);
  const perRun = listRunItemResults(ledger, kinds, range);
  const attempts = attemptRows(ledger, events);
  const perAttempt = attempts.map((a) => a.tokens);
  const keptFixes = tally(listItemResults(ledger, { kinds }, range)).kept;
  return {
    scope,
    summary: {
      tokens: tokensOf(total),
      costUsd: total.costUsd,
      subscriptionCoveredUsd: total.subscriptionCoveredUsd,
      billing: unique(calls.map((c) => c.billing)),
      keptFixes,
      costPerKeptFix: keptFixes === 0 ? null : total.costUsd / keptFixes,
      attempts: attempts.length,
      tokensPerAttemptMean: mean(perAttempt),
      tokensPerAttemptP90: percentile(perAttempt, 0.9),
      cacheShare: rate(total.cachedInputTokens, total.inputTokens),
    },
    chat,
    agents,
    runs: runRows(ledger, kinds, events, perRun).filter((r) => ids === null || ids.has(r.runId)),
    attempts,
    spenders: spenderRows(ledger, perRun, repo),
  };
}

/** True for an attempt the verdict kept. */
export const keptAttempt = (a: AttemptTokens): boolean => a.verdict === KEEP;
