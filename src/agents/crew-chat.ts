import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AgentWorkflowRunner,
  agentStep,
  defineTool,
  defineWorkflow,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
} from "@future-agi/omega-core";
import type { JsonObject, JsonValue, ModelProvider, ModelRequest, ModelResponse, ToolDefinition } from "@future-agi/omega-core";
import {
  buildNow,
  buildOverview,
  buildTouchPoints,
  getItemDetail,
  getRunDetail,
  itemTimings,
  listBenchmarks,
  listEvents,
  listItemResults,
  listRuns,
  runExists,
  type ItemResult,
  type Scope,
} from "../dashboard/data.js";
import { listCycles, outcomeText, verdictSentence } from "../adapt/cycles.js";
import { appendChatUsage, readChatUsage, type ChatUsageRecord } from "../dashboard/chat-usage.js";
import { pct } from "../dashboard/html.js";
import { parseRange } from "../dashboard/range.js";
import { buildReports } from "../dashboard/reports.js";
import { buildUnseen } from "../dashboard/seen.js";
import { buildUsage } from "../dashboard/usage.js";
import { getItem, listAdaptations, type Ledger } from "../ledger/db.js";
import { costUsd, type Prices } from "./dispatcher.js";

export const MAX_QUESTION_CHARS = 500;
export const MAX_TURN_CHARS = 1_500;
export const MAX_HISTORY_TURNS = 6;
export const MAX_TOOL_CALLS = 8;
export const CHAT_TIMEOUT_MS = 60_000;
export const MAX_TEXT_CHARS = 2_000;
export const MAX_ROWS = 50;
/** The longest code change a `get_item` diff view returns. */
export const MAX_DIFF_CHARS = 4_000;

export interface ChatTurn {
  role: "user" | "assistant";
  text: string;
}

export interface ChatInput {
  question: string;
  /** Earlier turns from the page, oldest first. */
  history: ChatTurn[];
}

export interface Citations {
  runs: string[];
  items: string[];
  prs: number[];
}

export interface ToolCallRecord {
  name: string;
  input: JsonObject;
}

export interface ChatUsage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export type ChatError = "tool_limit" | "timeout" | "model_error";

export interface ChatResult {
  answer: string;
  citations: Citations;
  toolCalls: ToolCallRecord[];
  usage: ChatUsage;
  /** Why the question was not answered, or null when it was. */
  error: ChatError | null;
}

/** The read-only ledger and the repo PR links point at. */
export interface ChatData {
  ledger: Ledger;
  repo: string | null;
  /** The data directory holding the chat usage log; absent or null when chat usage is not kept. */
  dataDir?: string | null;
}

export interface CrewChatDeps extends ChatData {
  provider: ModelProvider;
  prices: Prices;
  timeoutMs?: number;
  maxToolCalls?: number;
  /** One line per question: tool calls, tokens and cost, never the question. */
  log?: (line: string) => void;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The checked question and history from a request body, or the reason it is not valid. */
export function parseChatInput(body: unknown): ChatInput | string {
  if (!isRecord(body)) return "the body must be a JSON object";
  const question = typeof body.question === "string" ? body.question.trim() : "";
  if (question === "") return "question must be a non-empty string";
  if (question.length > MAX_QUESTION_CHARS) return `question is longer than ${MAX_QUESTION_CHARS} characters`;
  const raw = body.history ?? [];
  if (!Array.isArray(raw)) return "history must be an array";
  const history: ChatTurn[] = [];
  for (const t of raw.slice(-MAX_HISTORY_TURNS)) {
    if (!isRecord(t) || (t.role !== "user" && t.role !== "assistant") || typeof t.text !== "string") {
      return "each history turn needs a role of user or assistant and a text";
    }
    history.push({ role: t.role, text: t.text.slice(0, MAX_TURN_CHARS) });
  }
  return { question, history };
}

/** Fields of a tool result that have already been cut to their own limit. */
const OWN_LIMIT: ReadonlySet<string> = new Set(["patch"]);

function trimValue(v: unknown, cut: { any: boolean }, key = ""): JsonValue {
  if (typeof v === "string") {
    if (v.length <= MAX_TEXT_CHARS || OWN_LIMIT.has(key)) return v;
    cut.any = true;
    return `${v.slice(0, MAX_TEXT_CHARS)}… [cut; ${v.length} characters in all]`;
  }
  if (Array.isArray(v)) {
    if (v.length > MAX_ROWS) cut.any = true;
    return v.slice(0, MAX_ROWS).map((x) => trimValue(x, cut));
  }
  if (isRecord(v)) {
    const out: Record<string, JsonValue> = {};
    for (const [k, x] of Object.entries(v)) {
      if (x === undefined) continue;
      out[k] = trimValue(x, cut, k);
      if (Array.isArray(x) && x.length > MAX_ROWS) out[`${k}Total`] = x.length;
    }
    return out;
  }
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  return typeof v === "boolean" ? v : null;
}

/**
 * A tool result for the model: `found: true`, the data with long texts and lists cut (a cut list `k` gets
 * a `kTotal` count; a top-level list becomes `rows`), and `truncated` when anything was cut.
 */
export function foundResult(data: unknown): JsonObject {
  const cut = { any: false };
  const body = trimValue(Array.isArray(data) ? { rows: data } : data, cut);
  const fields = isRecord(body) ? body : { value: body };
  return { found: true, ...fields, truncated: cut.any || fields.truncated === true };
}

/** Fields that hold a share from 0 to 1. */
const SHARE_KEYS: ReadonlySet<string> = new Set(["rate", "keptRate", "firstTryKeptRate", "finalKeptRate", "keptRateWith", "keptRateWithout", "cacheShare"]);
const points = (v: number): string => `${v.toFixed(1)} points`;

function formatField(key: string, v: unknown, intervalAs: ((x: number) => string) | null): unknown {
  if (typeof v === "number" && SHARE_KEYS.has(key)) return pct(v);
  if (typeof v === "number" && key === "effect") return points(v);
  if (key === "interval" && intervalAs !== null && isRecord(v) && typeof v.low === "number" && typeof v.high === "number") {
    return { low: intervalAs(v.low), high: intervalAs(v.high) };
  }
  return formatRates(v);
}

/**
 * The data with rates as percentage strings with one decimal (`"46.9%"`), so the model never sees a raw
 * share. An interval beside an `effect` is in percentage points; beside a `rate` it is a share too.
 */
export function formatRates(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(formatRates);
  if (!isRecord(v)) return v;
  const intervalAs = "effect" in v ? points : "rate" in v ? pct : null;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, formatField(k, x, intervalAs)]));
}

export const notFoundResult = (what: string): JsonObject => ({ found: false, error: `not found: ${what} is not in the ledger` });

interface IdSets {
  runs: Set<string>;
  items: Set<string>;
  prs: Set<number>;
}

const newIdSets = (): IdSets => ({ runs: new Set(), items: new Set(), prs: new Set() });

function addId(key: string, value: string, inItem: boolean, ids: IdSets): void {
  if (key === "runId" || key === "scoutedIn") ids.runs.add(value);
  else if (key === "itemId" || key === "benchOf" || key === "retryOf" || (key === "id" && inItem)) ids.items.add(value);
}

/** Adds the run ids, item ids and PR numbers a tool result names. */
export function collectIds(v: unknown, ids: IdSets): void {
  if (Array.isArray(v)) {
    for (const x of v) collectIds(x, ids);
    return;
  }
  if (!isRecord(v)) return;
  const inItem = "ruleKey" in v || "arm" in v;
  for (const [k, x] of Object.entries(v)) {
    if (typeof x === "string") addId(k, x, inItem, ids);
    else if (k === "prNumber" && typeof x === "number") ids.prs.add(x);
    else collectIds(x, ids);
  }
}

export interface Mention {
  start: number;
  end: number;
  kind: "run" | "item" | "pr";
  id: string;
}

const SHORT_ID = 4;
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
const BEFORE = String.raw`(?<![\w./:-])`;
const BEFORE_SHORT = String.raw`(?<=\b[Ii]tems?\s+|` + "`)";
const AFTER = String.raw`(?![\w/:-]|\.\w)`;

/** Longest first; an id under 4 characters counts only after "item " or "items " or a backtick. */
const alternatives = (ids: readonly string[]): string =>
  [...ids]
    .sort((a, b) => b.length - a.length)
    .map((id) => (id.length < SHORT_ID ? BEFORE_SHORT : BEFORE) + escapeRe(id))
    .join("|");

/** Where the text names one of the known runs, items or PRs (`#11`, `PR 11`), in order. */
export function findMentions(text: string, known: Citations): Mention[] {
  const parts: string[] = [];
  if (known.runs.length > 0) parts.push(`(?<run>${alternatives(known.runs)})${AFTER}`);
  if (known.items.length > 0) parts.push(`(?<item>${alternatives(known.items)})${AFTER}`);
  // only digits make a PR number: `#7be65c372a` is an item id, never PR 7
  if (known.prs.length > 0) parts.push(String.raw`(?:#|\b(?:PR|pull request) ?#?)(?<pr>\d+)(?!\w)`);
  if (parts.length === 0) return [];
  const prs = new Set(known.prs);
  const out: Mention[] = [];
  for (const m of text.matchAll(new RegExp(parts.join("|"), "g"))) {
    const g = m.groups ?? {};
    const start = m.index;
    const end = start + m[0].length;
    if (g.run !== undefined) out.push({ start, end, kind: "run", id: g.run });
    else if (g.item !== undefined) out.push({ start, end, kind: "item", id: g.item });
    else if (g.pr !== undefined && prs.has(Number(g.pr))) out.push({ start, end, kind: "pr", id: g.pr });
  }
  return out;
}

/** The ids found in tool results that the answer names. */
export function citationsOf(answer: string, ids: IdSets): Citations {
  const mentions = findMentions(answer, { runs: [...ids.runs], items: [...ids.items], prs: [...ids.prs] });
  const of = (kind: Mention["kind"]): string[] => [...new Set(mentions.filter((m) => m.kind === kind).map((m) => m.id))];
  return { runs: of("run"), items: of("item"), prs: of("pr").map(Number) };
}

type ToolInput = Record<string, unknown>;

export interface ToolSpec {
  name: string;
  description: string;
  properties?: Record<string, JsonObject>;
  required?: string[];
  /** The data, or null when an id in the input is not in the ledger. */
  run: (data: ChatData, input: ToolInput) => unknown;
  missing?: (input: ToolInput) => string;
}

const ALL_KINDS: readonly string[] = ["night", "test"];
const str = (input: ToolInput, key: string): string | undefined => (typeof input[key] === "string" ? input[key] : undefined);
const scopeOf = (input: ToolInput): Scope => (input.includeBench === true ? "all" : "live");
const limitOf = (input: ToolInput): number =>
  typeof input.limit === "number" && Number.isFinite(input.limit) ? Math.max(1, Math.min(MAX_ROWS, Math.floor(input.limit))) : MAX_ROWS;

const BENCH_FLAG = { includeBench: { type: "boolean", description: "Also count bench (test) runs; live night runs only when absent." } };
const RUN_ID = { type: "string", description: "A run id such as night-2026-12-01." };
const ITEM_ID = { type: "string", description: "An item id." };
const LIMIT = { type: "integer", minimum: 1, maximum: MAX_ROWS, description: `Most rows to return (at most ${MAX_ROWS}).` };

function matchesItem(r: ItemResult, input: ToolInput): boolean {
  const rule = str(input, "rule");
  const file = str(input, "file");
  const verdict = str(input, "verdict");
  const reason = str(input, "reason");
  return (
    (rule === undefined || r.ruleKey === rule) &&
    (file === undefined || r.file.includes(file)) &&
    (verdict === undefined || (r.verdict ?? "NONE") === verdict) &&
    (reason === undefined || r.reasonCode === reason)
  );
}

/** The PR number a value names (`69`, "69", "#69"), or null when it is not one. */
export function parsePr(v: unknown): number | null {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim().replace(/^#/, "") : "";
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** The ids of the items whose final or any attempt has this PR number, in ledger order. */
function itemIdsOfPr(d: ChatData, pr: number): string[] {
  const rows = d.ledger.db.prepare("SELECT DISTINCT item_id FROM outcomes WHERE pr_number = ? ORDER BY rowid").all(pr) as { item_id: string }[];
  return rows.map((r) => r.item_id);
}

/** The item an id names: the id itself when the ledger has it, else the item of the PR it reads as (`#69`, `69`). */
export function resolveItemId(d: ChatData, raw: unknown): { id: string; resolvedFrom?: "pr" } {
  const id = String(raw);
  if (getItem(d.ledger, id) !== undefined) return { id };
  const pr = parsePr(id);
  const found = pr === null ? undefined : itemIdsOfPr(d, pr)[0];
  return found === undefined ? { id } : { id: found, resolvedFrom: "pr" };
}

function findItems(d: ChatData, input: ToolInput): unknown {
  const runId = str(input, "runId");
  const pr = input.pr === undefined ? null : parsePr(input.pr);
  if (input.pr !== undefined && pr === null) return { total: 0, truncated: false, items: [], note: "pr is not a PR number" };
  const prItems = pr === null ? null : new Set(itemIdsOfPr(d, pr));
  const all = runId === undefined ? listItemResults(d.ledger, { kinds: ALL_KINDS }) : getRunDetail(d.ledger, runId, d.repo)?.items;
  if (all === undefined) return null;
  const matches = all.filter((r) => matchesItem(r, input) && (prItems === null || prItems.has(r.id) || r.prNumber === pr));
  const limit = limitOf(input);
  return { total: matches.length, truncated: matches.length > limit, items: matches.slice(0, limit) };
}

function events(d: ChatData, input: ToolInput): unknown {
  const runId = str(input, "runId");
  const itemId = str(input, "itemId");
  if (runId !== undefined && !runExists(d.ledger, runId)) return null;
  if (itemId !== undefined && getItem(d.ledger, itemId) === undefined) return null;
  return listEvents(d.ledger, { runId, itemId, limit: limitOf(input) });
}

/** A run with its items sorted by when they were decided (oldest first, undecided last), each with its start and decision time. */
function runWithTimes(d: ChatData, input: ToolInput): unknown {
  const detail = getRunDetail(d.ledger, String(input.runId), d.repo);
  if (detail === null) return null;
  const times = itemTimings(d.ledger, detail.items);
  const items = detail.items
    .map((it) => ({ ...it, startedUtc: times.get(it.id)?.startedUtc ?? null, decidedUtc: times.get(it.id)?.decidedUtc ?? null }))
    .sort((a, b) => (a.decidedUtc === null ? 1 : 0) - (b.decidedUtc === null ? 1 : 0) || (a.decidedUtc ?? "").localeCompare(b.decidedUtc ?? ""));
  return { ...detail, items };
}

function issueMessages(text: string | null | undefined): string[] {
  if (text === null || text === undefined || text === "") return [];
  try {
    const v = JSON.parse(text) as unknown;
    return Array.isArray(v) ? v.filter((m): m is string => typeof m === "string") : [text];
  } catch {
    return [text];
  }
}

/** The code change of an item's final (or given) attempt: diff as `patch` cut at 4,000 characters, file, rule, issue messages, lines changed. */
function itemPatch(d: ChatData, input: ToolInput): unknown {
  const { id: itemId, resolvedFrom } = resolveItemId(d, input.itemId);
  const detail = getItemDetail(d.ledger, itemId, d.repo);
  if (detail === null) return null;
  const want = typeof input.attempt === "number" && Number.isFinite(input.attempt) ? Math.floor(input.attempt) : null;
  const attempt = want === null ? (detail.attempts.findLast((a) => a.verdict !== null) ?? detail.attempts.at(-1)) : detail.attempts.find((a) => a.attempt === want);
  const base = { itemId, ...(resolvedFrom === undefined ? {} : { resolvedFrom }), ruleKey: detail.item.ruleKey, file: detail.item.file };
  if (attempt === undefined) return { ...base, attempt: want, patch: null, truncated: false, note: "the item has no such attempt" };
  const row = d.ledger.db.prepare("SELECT issue_messages FROM outcomes WHERE item_id = ? AND attempt = ?").get(itemId, attempt.attempt) as
    | { issue_messages: string | null }
    | undefined;
  const diff = attempt.diff;
  const cut = diff !== null && diff.length > MAX_DIFF_CHARS;
  return {
    ...base,
    attempt: attempt.attempt,
    runId: attempt.runId,
    verdict: attempt.verdict,
    reasonCode: attempt.reasonCode,
    prNumber: attempt.prNumber,
    linesChanged: attempt.linesChanged,
    issueMessages: issueMessages(row?.issue_messages),
    patch: diff === null || !cut ? diff : diff.slice(0, MAX_DIFF_CHARS),
    patchChars: diff?.length ?? 0,
    truncated: cut,
  };
}

function itemOrPatch(d: ChatData, input: ToolInput): unknown {
  if (input.diff === true) return itemPatch(d, input);
  const { id, resolvedFrom } = resolveItemId(d, input.itemId);
  const detail = getItemDetail(d.ledger, id, d.repo);
  return detail === null || resolvedFrom === undefined ? detail : { ...detail, resolvedFrom };
}

const eventsMissing = (input: ToolInput): string =>
  [input.runId === undefined ? "" : `run ${String(input.runId)}`, input.itemId === undefined ? "" : `item ${String(input.itemId)}`]
    .filter((s) => s !== "")
    .join(" or ");

export const CHAT_TOOLS: readonly ToolSpec[] = [
  {
    name: "get_overview",
    description:
      "Live production totals: how many items were tried, kept and rejected, first-try and final kept rates, kept fixes with PRs, why fixes were rejected, and kept/rejected per night. Not for whether memory or repair works: use get_benchmarks.",
    properties: BENCH_FLAG,
    run: (d, i) => buildOverview(d.ledger, d.repo, scopeOf(i)),
  },
  {
    name: "get_now",
    description: "Is the crew running right now, and what is it doing: the run still going, its current item, attempt and step, and the last 50 events.",
    run: (d) => buildNow(d.ledger),
  },
  {
    name: "list_runs",
    description:
      "Which runs there were and how each went: every run, newest first, with kind (night = live, test = bench), start and end times (startedUtc, endedUtc), tried, kept, rejected, needed-repair and kept-after-repair counts.",
    run: (d) => listRuns(d.ledger),
  },
  {
    name: "get_run",
    description:
      "What happened in one run: the items it worked on, each with its final verdict in that run, reason code, attempts, PR number, and startedUtc and decidedUtc. Items are sorted by decision time, oldest first, so the first item is the first decided; use these times for first, last, before or after questions.",
    properties: { runId: RUN_ID },
    required: ["runId"],
    run: runWithTimes,
    missing: (i) => `run ${String(i.runId)}`,
  },
  {
    name: "get_item",
    description:
      "Why was an item kept or rejected, and was it ever fixed: its rule and file, the run that scouted it (scoutedIn), per attempt the run that worked it, steps, check output tails, diff, lessons shown, verdict and PR; its bench and repair copies with their final verdicts, or for a copy its original; retryOf (the rejected item a fresh retry repeats, with retried for its final result) and retries (the retries queued for it); closeout and events. For the code change itself (before/after, how it was fixed) set diff to true: it returns the final attempt's patch (or that of `attempt`) with file, rule, issue messages and lines changed; the patch is cut at 4,000 characters (truncated: true). PR numbers (`#69`) are not item ids: use find_items({ pr }) first, then this tool; an id that is not an item but reads as a PR number is resolved through the PR (resolvedFrom: \"pr\").",
    properties: {
      itemId: ITEM_ID,
      diff: { type: "boolean", description: "Return only the code change of one attempt (patch, file, rule, issue messages, lines changed)." },
      attempt: { type: "integer", minimum: 1, description: "With diff: the attempt to show; the final attempt when absent." },
    },
    required: ["itemId"],
    run: itemOrPatch,
    missing: (i) => `item ${String(i.itemId)}`,
  },
  {
    name: "find_items",
    description:
      "Which items match a rule, file, verdict or reason: each with its final verdict, reason code, attempts, lines changed and PR. Without runId: all runs, each item once by its final attempt. To find the item of a PR number (`#69`) pass pr.",
    properties: {
      runId: RUN_ID,
      rule: { type: "string", description: "Exact Sonar rule key, such as typescript:S1854." },
      file: { type: "string", description: "Part of the file path." },
      verdict: { type: "string", enum: ["KEEP", "REJECT", "NONE"], description: "Final verdict; NONE for items with no outcome yet." },
      reason: { type: "string", description: "Reason code of the final attempt, such as TEST_FAIL." },
      pr: { type: ["integer", "string"], description: "A PR number such as 69 or \"#69\": items whose final or any attempt has that PR." },
      limit: LIMIT,
    },
    run: findItems,
    missing: (i) => `run ${String(i.runId)}`,
  },
  {
    name: "get_touch_points",
    description: "Where in the code the crew works and how well per place: tried, kept, rejected, kept rate and lines changed per file, directory and Sonar rule, most tried first.",
    properties: BENCH_FLAG,
    run: (d, i) => buildTouchPoints(d.ledger, scopeOf(i)),
  },
  {
    name: "get_benchmarks",
    description:
      "Experiments: with/without memory A/B tests (kind pairs, with a verdict) and repair-replay runs (kind repair: how many failed first tries a repair attempt fixed, rate and 95% interval). Use for whether memory or repair works.",
    run: (d) => listBenchmarks(d.ledger),
  },
  {
    name: "get_events",
    description: "What happened step by step, as logged: the newest events, newest first, of one run and/or one item, or of all runs.",
    properties: { runId: RUN_ID, itemId: ITEM_ID, limit: LIMIT },
    run: events,
    missing: eventsMissing,
  },
];

/** Read-only token use and cost, the same data as the dashboard's Usage page and `/api/usage`. */
export const GET_USAGE_TOOL: ToolSpec = {
  name: "get_usage",
  description: "Token use and cost per agent, run and item, with the chat's own totals (all time); use for questions about how much the agents spent.",
  properties: BENCH_FLAG,
  run: (d, i) => buildUsage(d.ledger, d.repo, scopeOf(i), d.dataDir ? readChatUsage(d.dataDir) : null),
};

/** Read-only: the same data as the dashboard's `/api/seen`. */
export const GET_UNSEEN_TOOL: ToolSpec = {
  name: "get_unseen_runs",
  description: "Runs the user has not opened yet (finished live night runs), oldest first, with the IST night each started in; use for 'what happened since I last looked'.",
  run: (d) => buildUnseen(d.ledger, d.dataDir),
};

/** Read-only: the range summary of the Reports page and its JSON download. */
export const GET_REPORT_TOOL: ToolSpec = {
  name: "get_report",
  description:
    "How a stretch of nights went: nights, items tried, kept and kept rate, first-try vs final, PRs, rejected by reason, repairs and estimated cost over IST dates from to to (YYYY-MM-DD, inclusive; both optional, none = all nights). Use for 'how did last week go?'.",
  properties: {
    from: { type: "string", description: "First IST date, YYYY-MM-DD." },
    to: { type: "string", description: "Last IST date, YYYY-MM-DD." },
  },
  run: (d, i) => {
    const q = new URLSearchParams();
    for (const k of ["from", "to"]) {
      const v = str(i, k);
      if (v !== undefined) q.set(k, v);
    }
    const parsed = parseRange(q);
    if (parsed.error !== null) return { error: parsed.error };
    const data = buildReports(d.ledger, d.repo ?? "", parsed.range);
    return { range: data.range, summary: data.summary, nights: data.nights.map((n) => ({ runId: n.runId, night: n.night, tried: n.facts.itemsTried, kept: n.facts.itemsKept, costUsd: n.costUsd })) };
  },
};

/** Every tool the chat agent can call. */
/** Read-only: the same adaptations as the dashboard's Self-improvement page. */
export const GET_ADAPTATIONS_TOOL: ToolSpec = {
  name: "get_adaptations",
  description:
    "How the crew changes itself: every adaptation (lessons, repair loop, prompt hint), newest first, with status (candidate, adopted, rejected, retired), the benchmark label that is its evidence, verdict, effect, 95% interval and n; and every self-improvement cycle (the guidance it wrote and compared, its outcome, test numbers, train and test items). Use for whether a change was adopted and why.",
  run: (d) => ({
    rows: listAdaptations(d.ledger),
    cycles: listCycles(d.ledger).map((c) => ({ ...c, outcome: outcomeText(c), summary: verdictSentence(c) })),
  }),
};

const AGENT_TOOLS: readonly ToolSpec[] = [...CHAT_TOOLS, GET_USAGE_TOOL, GET_UNSEEN_TOOL, GET_REPORT_TOOL, GET_ADAPTATIONS_TOOL];

/** The tool calls, ids seen and stop reason of one question. */
class ChatSession {
  readonly calls: ToolCallRecord[] = [];
  readonly ids = newIdSets();
  stop: ChatError | null = null;

  constructor(
    private readonly data: ChatData,
    readonly maxCalls: number,
    private readonly onStop: () => void,
  ) {}

  halt(reason: ChatError): void {
    if (this.stop !== null) return;
    this.stop = reason;
    this.onStop();
  }

  call(spec: ToolSpec, input: JsonObject): JsonObject {
    if (this.calls.length >= this.maxCalls) {
      this.halt("tool_limit");
      return { found: false, error: `tool call limit of ${this.maxCalls} reached` };
    }
    const args = Object.fromEntries(Object.entries(input).filter(([k]) => k !== "callId"));
    this.calls.push({ name: spec.name, input: args });
    const result = runChatTool(this.data, spec.name, args);
    if (result.found === true) collectIds(result, this.ids);
    return result;
  }
}

/** Runs one chat tool on the ledger: its trimmed result, or a not-found result for an unknown id. */
export function runChatTool(data: ChatData, name: string, input: ToolInput = {}): JsonObject {
  const spec = AGENT_TOOLS.find((t) => t.name === name);
  if (spec === undefined) throw new Error(`unknown chat tool: ${name}`);
  return runToolSpec(data, spec, input);
}

/** Runs one tool spec on the ledger: its trimmed result, or a not-found result for an unknown id. */
export function runToolSpec(data: ChatData, spec: ToolSpec, input: ToolInput = {}): JsonObject {
  const result = spec.run(data, input);
  return result === null ? notFoundResult(spec.missing?.(input) ?? spec.name) : foundResult(formatRates(result));
}

function toTool(spec: ToolSpec, session: ChatSession): ToolDefinition {
  return defineTool({
    name: spec.name,
    description: spec.description,
    inputSchema: { type: "object", properties: spec.properties ?? {}, required: spec.required ?? [], additionalProperties: false },
    annotations: { readOnly: true },
    execute: (input: JsonObject) => session.call(spec, input),
  });
}

/** Settles with `work`, or rejects with the signal's reason once it aborts. */
function untilAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  work.catch(() => undefined);
  let onAbort = (): void => undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  return Promise.race([work, aborted]).finally(() => signal.removeEventListener("abort", onAbort));
}

function countingProvider(inner: ModelProvider, signal: AbortSignal, tally: { input: number; output: number }): ModelProvider {
  return {
    id: inner.id,
    supports: inner.supports,
    toolResultMedia: inner.toolResultMedia,
    honorsMaxOutputTokens: inner.honorsMaxOutputTokens,
    capabilities: inner.capabilities,
    limits: inner.limits,
    async generate(request: ModelRequest): Promise<ModelResponse> {
      const response = await untilAbort(inner.generate(request), signal);
      tally.input += response.usage?.inputTokens ?? 0;
      tally.output += response.usage?.outputTokens ?? 0;
      return response;
    },
  };
}

function loadInstructions(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return readFileSync(resolve(here, "..", "..", "prompts", "crew-chat.md"), "utf8");
}

/** The model input: earlier turns, then the question. */
export function chatPrompt(input: ChatInput): string {
  const earlier = input.history.map((t) => `${t.role === "user" ? "Person" : "Guide"}: ${t.text}`);
  return [...(earlier.length === 0 ? [] : ["Earlier in this conversation:", ...earlier, ""]), `Question: ${input.question}`].join("\n");
}

async function runChat(deps: CrewChatDeps, input: ChatInput, session: ChatSession, signal: AbortSignal, tally: { input: number; output: number }): Promise<string> {
  const provider = countingProvider(deps.provider, signal, tally);
  const tools = new ToolRegistry({ validateInput: true });
  for (const spec of AGENT_TOOLS) tools.register(toTool(spec, session));
  const agent = { id: "crew-chat", name: "crew-chat", instructions: loadInstructions(), model: provider.id, tools: AGENT_TOOLS.map((t) => t.name) };
  const workflow = defineWorkflow({ name: "crew-chat", steps: [agentStep("answer", agent, { inline: true })] });
  const runtime = new OmegaRuntime({ providers: new ProviderRegistry().register(provider), tools, maxTurns: session.maxCalls });
  const runner = new AgentWorkflowRunner({ runtime, journal: false });
  const out = await untilAbort(runner.run(workflow.workflow, { input: chatPrompt(input), signal }), signal);
  if (out.status !== "succeeded") throw new Error(`chat workflow ${out.status}`);
  return (typeof out.output === "string" ? out.output : JSON.stringify(out.output)).trim();
}

function errorAnswer(error: ChatError, maxCalls: number, timeoutMs: number): string {
  if (error === "tool_limit") return `I stopped: answering needed more than ${maxCalls} ledger lookups. Try a narrower question.`;
  if (error === "timeout") return `I stopped: answering took longer than ${Math.round(timeoutMs / 1000)} seconds. Try again or ask a narrower question.`;
  return "I could not answer: the model call failed or gave no answer. Try again later.";
}

/** Answers one question with the read-only tools; never throws, and a stopped run gets an error answer. */
export async function askCrew(deps: CrewChatDeps, input: ChatInput): Promise<ChatResult> {
  const maxCalls = deps.maxToolCalls ?? MAX_TOOL_CALLS;
  const timeoutMs = deps.timeoutMs ?? CHAT_TIMEOUT_MS;
  const controller = new AbortController();
  const session = new ChatSession(deps, maxCalls, () => controller.abort(new Error("chat stopped")));
  const tally = { input: 0, output: 0 };
  const timer = setTimeout(() => session.halt("timeout"), timeoutMs);
  let answer = "";
  try {
    answer = await runChat(deps, input, session, controller.signal, tally);
  } catch {
    // Omega's last turn has tools off; a model still calling tools after the cap ends the run here
    if (session.calls.length >= maxCalls) session.halt("tool_limit");
  } finally {
    clearTimeout(timer);
  }
  const error = session.stop ?? (answer === "" ? "model_error" : null);
  return {
    answer: error === null ? answer : errorAnswer(error, maxCalls, timeoutMs),
    citations: error === null ? citationsOf(answer, session.ids) : { runs: [], items: [], prs: [] },
    toolCalls: session.calls,
    usage: { inputTokens: tally.input, outputTokens: tally.output, costUsd: costUsd(deps.prices, tally.input, tally.output) },
    error,
  };
}

/** The journal line for one question: tool calls, tokens and cost, without the question. */
export function chatLogLine(r: ChatResult): string {
  const tools = r.toolCalls.map((c) => c.name).join(",") || "none";
  return `ask: tools=${tools} calls=${r.toolCalls.length} inputTokens=${r.usage.inputTokens} outputTokens=${r.usage.outputTokens} costUsd=${r.usage.costUsd.toFixed(6)} error=${r.error ?? "none"}`;
}

/** The usage line of one answered question: tokens, cost and tool names, never the question or the answer. */
export function chatUsageRecord(r: ChatResult, model: string, now: Date = new Date()): ChatUsageRecord {
  return {
    ts: now.toISOString(),
    model,
    inputTokens: r.usage.inputTokens,
    outputTokens: r.usage.outputTokens,
    costUsd: r.usage.costUsd,
    tools: r.toolCalls.map((c) => c.name),
  };
}

/** The chat of one dashboard server: one question at a time. */
export class CrewChat {
  private running = false;

  constructor(readonly deps: CrewChatDeps) {}

  get modelId(): string {
    return this.deps.provider.id;
  }

  get busy(): boolean {
    return this.running;
  }

  /** Appends the question's usage to the data directory's log when there is one and the model was used; a failed write is logged, not thrown. */
  private recordUsage(r: ChatResult): void {
    const dir = this.deps.dataDir;
    if (!dir || r.usage.inputTokens + r.usage.outputTokens === 0) return;
    try {
      appendChatUsage(dir, chatUsageRecord(r, this.modelId));
    } catch (e) {
      this.deps.log?.(`ask: chat usage not recorded: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** The answer, or null while another question is still being answered. */
  tryAsk(input: ChatInput): Promise<ChatResult> | null {
    if (this.running) return null;
    this.running = true;
    return askCrew(this.deps, input)
      .then((r) => {
        this.deps.log?.(chatLogLine(r));
        this.recordUsage(r);
        return r;
      })
      .finally(() => {
        this.running = false;
      });
  }
}
