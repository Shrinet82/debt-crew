import { createHash } from "node:crypto";
import { createBm25Index, type Bm25Index } from "@future-agi/omega-memory/lexical";
import type { MemoryOutcome } from "../ledger/db.js";
import { KEEP } from "../reasons.js";
import { splitIdentifiers } from "./tokens.js";

export const SCORE_FLOOR = 0.3;
export const MAX_EXAMPLES = 3;
export const MAX_FAILED_EXAMPLES = 1;

export type Trust = "merged" | "kept" | "failed" | "closed";

export interface MemoryIndex {
  index: Bm25Index;
  rows: Map<string, MemoryOutcome>;
  snapshot: string;
}

export interface MemoryQuery {
  itemId: string;
  ruleKey: string;
  issueMessages: string[];
  file: string;
  context: string;
  excludeItemIds?: string[];
}

export interface RetrievedExample {
  id: string;
  score: number;
  ratio: number;
  trust: Trust;
}

export const outcomeId = (itemId: string, attempt: number): string => `${itemId}:${attempt}`;

export function parseOutcomeId(id: string): { itemId: string; attempt: number } | null {
  const at = id.lastIndexOf(":");
  const attempt = Number(id.slice(at + 1));
  if (at <= 0 || !Number.isInteger(attempt)) return null;
  return { itemId: id.slice(0, at), attempt };
}

export function messagesOf(raw: string | null): string[] {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.filter((m): m is string => typeof m === "string");
  } catch {
    return [raw];
  }
  return [raw];
}

export function changedLines(diff: string): string[] {
  return diff
    .split("\n")
    .filter((l) => (l.startsWith("+") && !l.startsWith("+++")) || (l.startsWith("-") && !l.startsWith("---")));
}

function documentText(row: MemoryOutcome): string {
  return splitIdentifiers(
    [row.ruleKey ?? "", ...messagesOf(row.issueMessages), row.file ?? "", row.context ?? "", ...changedLines(row.diff)].join("\n"),
  );
}

export function buildMemoryIndex(rows: MemoryOutcome[]): MemoryIndex {
  const index = createBm25Index();
  const byId = new Map<string, MemoryOutcome>();
  for (const row of rows) {
    const id = outcomeId(row.itemId, row.attempt);
    byId.set(id, row);
    index.add(id, documentText(row));
  }
  const ids = [...byId.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const snapshot = createHash("sha256").update(ids.join("\n")).digest("hex").slice(0, 12);
  return { index, rows: byId, snapshot };
}

export function trustOf(row: MemoryOutcome): Trust {
  if (row.humanDecision === "merged") return "merged";
  if (row.humanDecision === "closed") return "closed";
  return row.verdict === KEEP ? "kept" : "failed";
}

export function retrieveExamples(memory: MemoryIndex, query: MemoryQuery): RetrievedExample[] {
  const admitted = new Set<string>();
  const excluded = new Set([query.itemId, ...(query.excludeItemIds ?? [])]);
  for (const [id, row] of memory.rows) if (!excluded.has(row.itemId)) admitted.add(id);
  if (admitted.size === 0) return [];
  const text = splitIdentifiers([query.ruleKey, ...query.issueMessages, query.file, query.context].join("\n"));
  const scored = memory.index.scoreWithStatistics(text, admitted, admitted.size);
  if (scored.ceiling <= 0) return [];
  const kept: RetrievedExample[] = [];
  const sameRule = new Set<string>();
  for (const hit of scored.hits) {
    const row = memory.rows.get(hit.id);
    if (!row || hit.score < SCORE_FLOOR * scored.ceiling) continue;
    kept.push({
      id: hit.id,
      score: hit.score,
      ratio: hit.score / scored.ceiling,
      trust: trustOf(row),
    });
    if (row.ruleKey === query.ruleKey) sameRule.add(hit.id);
  }
  kept.sort((a, b) => b.score - a.score);
  const ordered = [...kept.filter((k) => sameRule.has(k.id)), ...kept.filter((k) => !sameRule.has(k.id))];
  const out: RetrievedExample[] = [];
  let failed = 0;
  for (const ex of ordered) {
    if (out.length >= MAX_EXAMPLES) break;
    if (ex.trust === "failed" || ex.trust === "closed") {
      if (failed >= MAX_FAILED_EXAMPLES) continue;
      failed++;
    }
    out.push(ex);
  }
  return out;
}
