import { closeSync, openSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";

/** The chat's usage log inside the data directory: one JSON line per answered question. */
export const CHAT_USAGE_FILE = "chat-usage.jsonl";

/** What one answered question used; never the question or the answer. */
export interface ChatUsageRecord {
  ts: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  tools: string[];
}

/** The chat's usage summed over the whole log. */
export interface ChatTotals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  models: string[];
}

export const EMPTY_CHAT_TOTALS: Readonly<ChatTotals> = { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, models: [] };

/** Appends one line to the log, creating the file with mode 0600. */
export function appendChatUsage(dataDir: string, record: ChatUsageRecord): void {
  const fd = openSync(join(dataDir, CHAT_USAGE_FILE), "a", 0o600);
  try {
    writeSync(fd, `${JSON.stringify(record)}\n`);
  } finally {
    closeSync(fd);
  }
}

const count = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

/** The record a log line holds, or null for a line that is not one. */
export function parseChatUsageLine(line: string): ChatUsageRecord | null {
  let v: unknown;
  try {
    v = JSON.parse(line) as unknown;
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  const inputTokens = count(r.inputTokens);
  const outputTokens = count(r.outputTokens);
  const costUsd = count(r.costUsd);
  if (inputTokens === null || outputTokens === null || costUsd === null) return null;
  return {
    ts: typeof r.ts === "string" ? r.ts : "",
    model: typeof r.model === "string" ? r.model : "",
    inputTokens,
    outputTokens,
    costUsd,
    tools: Array.isArray(r.tools) ? r.tools.filter((t): t is string => typeof t === "string") : [],
  };
}

/** The log summed; a missing file is zeros and a corrupt line is skipped. */
export function readChatUsage(dataDir: string): ChatTotals {
  let text: string;
  try {
    text = readFileSync(join(dataDir, CHAT_USAGE_FILE), "utf8");
  } catch {
    return { ...EMPTY_CHAT_TOTALS, models: [] };
  }
  const totals: ChatTotals = { ...EMPTY_CHAT_TOTALS, models: [] };
  const models = new Set<string>();
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const r = parseChatUsageLine(line);
    if (r === null) continue;
    totals.calls += 1;
    totals.inputTokens += r.inputTokens;
    totals.outputTokens += r.outputTokens;
    totals.costUsd += r.costUsd;
    if (r.model !== "") models.add(r.model);
  }
  totals.models = [...models];
  return totals;
}
