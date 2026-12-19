import { createHash } from "node:crypto";
import { z } from "zod";
import { costUsd, type Prices } from "../agents/dispatcher.js";
import {
  insertLesson,
  listLessons,
  listMemoryOutcomes,
  recordEvent,
  type Lesson,
  type Ledger,
  type MemoryOutcome,
} from "../ledger/db.js";
import { changedLines, messagesOf } from "./retrieve.js";

export const MAX_LESSONS_SHOWN = 5;
export const MAX_GROUP_DIFFS = 5;
export const MAX_DIFF_CHARS = 1200;
export const MAX_ERROR_CHARS = 600;
export const MAX_MESSAGE_CHARS = 300;
export const MAX_LESSON_CHARS = 400;
export const SKIPPED_REASON = "TIRION_NO_CHANGE";

export type LessonsMode = "off" | "promoted" | "candidate";

export interface RejectionGroup {
  ruleKey: string;
  reasonCode: string;
  rows: MemoryOutcome[];
}

export interface LessonAnswer {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

export type AskLesson = (prompt: string) => Promise<LessonAnswer>;

export interface DistillDeps {
  ask: AskLesson;
  modelId: string;
  prices: Prices;
  runId: string | null;
}

export interface DistillLine {
  id: string;
  ruleKey: string;
  reasonCode: string;
  text: string;
}

const lessonSchema = z.string().trim().min(1).max(MAX_LESSON_CHARS);

/** Groups rejected outcomes (bench copies are already excluded by the caller) by rule and reason. */
export function groupRejections(rows: readonly MemoryOutcome[]): RejectionGroup[] {
  const groups = new Map<string, RejectionGroup>();
  for (const row of rows) {
    if (row.verdict !== "REJECT" || row.ruleKey === null || row.reasonCode === null) continue;
    if (row.reasonCode === SKIPPED_REASON) continue;
    const key = JSON.stringify([row.ruleKey, row.reasonCode]);
    const group = groups.get(key) ?? { ruleKey: row.ruleKey, reasonCode: row.reasonCode, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  return [...groups.values()];
}

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function sourceIdsOf(group: RejectionGroup): string[] {
  return [...new Set(group.rows.map((r) => r.itemId))].sort(byCodeUnit);
}

export function lessonId(ruleKey: string, reasonCode: string, sourceItemIds: readonly string[]): string {
  const ids = [...new Set(sourceItemIds)].sort(byCodeUnit);
  return createHash("sha256").update(JSON.stringify([ruleKey, reasonCode, ids])).digest("hex").slice(0, 16);
}

function cap(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n[cut]`;
}

export function buildLessonPrompt(group: RejectionGroup): string {
  const out: string[] = [
    `Rule: ${group.ruleKey}`,
    `Reason code of every rejection below: ${group.reasonCode}`,
    "",
    "Below are rejected attempts to fix this SonarQube rule. Write one lesson of at most 2 sentences, in the form \"Do not ...; instead ...\", about what went wrong and how to avoid it. Answer with the lesson text only.",
  ];
  group.rows.slice(0, MAX_GROUP_DIFFS).forEach((row, i) => {
    out.push("", `## Attempt ${i + 1}`);
    const messages = messagesOf(row.issueMessages).slice(0, 5).map((m) => cap(m, MAX_MESSAGE_CHARS));
    if (messages.length > 0) out.push("Issue messages:", ...messages.map((m) => `- ${m}`));
    if (row.detailError) out.push("Error:", "```", cap(row.detailError, MAX_ERROR_CHARS), "```");
    out.push("Changed lines:", "```diff", cap(changedLines(row.diff).join("\n"), MAX_DIFF_CHARS), "```");
  });
  return `${out.join("\n")}\n`;
}

export function checkLesson(answer: string): { ok: true; text: string } | { ok: false; error: string } {
  const parsed = lessonSchema.safeParse(answer);
  if (parsed.success) return { ok: true, text: parsed.data };
  return { ok: false, error: parsed.error.issues.map((i) => i.message).join("; ") };
}

/** Run id for one distill call: `lessons-` plus the UTC timestamp, digits only. */
export function lessonsRunId(now = new Date()): string {
  return `lessons-${now.toISOString().replace(/\.\d+Z$/, "Z").replace(/[-:]/g, "")}`;
}

/** Distills one candidate lesson per new (rule, reason) group. Safe to repeat: known ids are skipped. */
export async function distillLessons(ledger: Ledger, deps: DistillDeps): Promise<DistillLine[]> {
  const known = new Set(listLessons(ledger).map((l) => l.id));
  const lines: DistillLine[] = [];
  for (const group of groupRejections(listMemoryOutcomes(ledger))) {
    const sources = sourceIdsOf(group);
    const id = lessonId(group.ruleKey, group.reasonCode, sources);
    if (known.has(id)) continue;
    const base = { id, rule: group.ruleKey, reason: group.reasonCode, sources };
    let answer: LessonAnswer;
    try {
      answer = await deps.ask(buildLessonPrompt(group));
    } catch (e) {
      recordEvent(ledger, {
        runId: deps.runId,
        type: "lesson_failed",
        detail: { ...base, kind: "model_error", error: e instanceof Error ? e.message : String(e) },
      });
      continue;
    }
    const usage = {
      model: deps.modelId,
      inputTokens: answer.inputTokens,
      outputTokens: answer.outputTokens,
      costUsd: costUsd(deps.prices, answer.inputTokens, answer.outputTokens),
    };
    const checked = checkLesson(answer.text);
    if (!checked.ok) {
      recordEvent(ledger, {
        runId: deps.runId,
        type: "lesson_failed",
        detail: { ...base, kind: "bad_answer", error: checked.error, ...usage },
      });
      continue;
    }
    insertLesson(ledger, { id, ruleKey: group.ruleKey, reasonCode: group.reasonCode, text: checked.text, sourceItemIds: sources });
    known.add(id);
    recordEvent(ledger, { runId: deps.runId, type: "lesson_distilled", detail: { ...base, ...usage } });
    lines.push({ id, ruleKey: group.ruleKey, reasonCode: group.reasonCode, text: checked.text });
  }
  return lines;
}

export interface LessonQuery {
  ruleKey: string;
  itemId: string;
  benchOf: string | null;
  mode: LessonsMode;
}

/** Lessons for a rule, newest first, leaving out any that were learned from the item itself or its bench original. */
export function selectLessons(all: readonly Lesson[], q: LessonQuery): Lesson[] {
  if (q.mode === "off") return [];
  const shown = q.mode === "candidate" ? ["candidate", "promoted"] : ["promoted"];
  const own = new Set([q.itemId, ...(q.benchOf === null ? [] : [q.benchOf])]);
  return all
    .filter((l) => l.ruleKey === q.ruleKey && shown.includes(l.status) && !l.sourceItemIds.some((s) => own.has(s)))
    .sort((a, b) => (b.createdUtc ?? "").localeCompare(a.createdUtc ?? "") || a.id.localeCompare(b.id))
    .slice(0, MAX_LESSONS_SHOWN);
}
