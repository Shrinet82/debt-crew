import { createHash } from "node:crypto";
import { createBm25Index } from "@future-agi/omega-memory/lexical";
import { z } from "zod";
import { costUsd, type Prices } from "../agents/dispatcher.js";
import { asNumber, asRecord, asString, countTargetIssues, type OriginalIssue } from "../crew/pure.js";
import type { SonarIssue } from "../clients/sonar.js";
import {
  insertLesson,
  listDistillOutcomes,
  listLessons,
  listSteps,
  recordEvent,
  setLessonStatus,
  type DistillOutcome,
  type Lesson,
  type Ledger,
  type StepRow,
} from "../ledger/db.js";
import { failureEvidence, LESSON_REASONS, storedNewIssues, type IssueNote } from "./evidence.js";
import { changedLines, messagesOf } from "./retrieve.js";
import { splitIdentifiers } from "./tokens.js";

export const MAX_LESSONS_SHOWN = 3;
export const SHOWN_SCORE_RATIO = 0.5;
export const MAX_DIFF_CHARS = 1200;
export const MAX_CONTEXT_CHARS = 1500;
export const MAX_MESSAGE_CHARS = 300;
export const MAX_LESSON_CHARS = 400;
export const SKIPPED_REASON = "TIRION_NO_CHANGE";

export type LessonsMode = "off" | "promoted" | "candidate";

export interface LessonAnswer {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

export type AskLesson = (prompt: string) => Promise<LessonAnswer>;

export interface PullRequestIssuesSource {
  pullRequestNewIssues(projectKey: string, prNumber: number): Promise<SonarIssue[]>;
}

export interface DistillDeps {
  ask: AskLesson;
  modelId: string;
  prices: Prices;
  runId: string | null;
  sonar?: PullRequestIssuesSource;
  projectKey?: string;
}

export interface DistillLine {
  id: string;
  ruleKey: string;
  reasonCode: string;
  text: string;
}

const lessonSchema = z.string().trim().min(1).max(MAX_LESSON_CHARS);

export function lessonId(ruleKey: string, reasonCode: string, outcomeItemId: string, attempt: number): string {
  return createHash("sha256").update(JSON.stringify([ruleKey, reasonCode, outcomeItemId, attempt])).digest("hex").slice(0, 16);
}

function cap(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n[cut]`;
}

/** Text a lesson is matched on: the flagged code plus the removed and added lines of the failed diff. */
export function matchTextOf(row: Pick<DistillOutcome, "context" | "diff">): string {
  return [row.context ?? "", ...changedLines(row.diff)].join("\n");
}

export function buildLessonPrompt(row: DistillOutcome, evidence: string): string {
  const messages = messagesOf(row.issueMessages).slice(0, 5).map((m) => cap(m, MAX_MESSAGE_CHARS));
  const out: string[] = [
    `Rule: ${row.ruleKey ?? ""}`,
    `Reason code of the rejection: ${row.reasonCode ?? ""}`,
    "",
    "Below is one rejected attempt to fix this SonarQube rule. Write one lesson of at most 2 sentences: \"Do not <the specific construct or change that was made, quoting the regex fragment if short>, because <what broke, from the evidence>; instead <a concrete alternative that keeps the same matches>.\" Name the construct; do not give general advice. Answer with the lesson text only.",
    "",
  ];
  if (messages.length > 0) out.push("Flagged issue messages:", ...messages.map((m) => `- ${m}`), "");
  if (row.context) out.push("Original flagged code:", "```", cap(row.context, MAX_CONTEXT_CHARS), "```", "");
  out.push("Changed lines of the failed diff:", "```diff", cap(changedLines(row.diff).join("\n"), MAX_DIFF_CHARS), "```", "");
  out.push("What broke:", "```", evidence, "```");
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

function originalIssuesOf(steps: readonly StepRow[]): OriginalIssue[] {
  const raw = asRecord(steps.find((s) => s.step === "claimed")?.result).issues;
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => {
    const r = asRecord(entry);
    return { rule: asString(r.rule) ?? "", file: asString(r.file) ?? "", line: asNumber(r.line) };
  });
}

/** New issues of an old attempt that stored none: fetched once from its pull request; null when unavailable. */
async function fetchNewIssues(
  deps: DistillDeps,
  row: DistillOutcome,
  steps: readonly StepRow[],
): Promise<IssueNote[] | null> {
  if (row.reasonCode !== "NEW_SONAR_ISSUES" || storedNewIssues(steps) !== null) return null;
  if (!deps.sonar || !deps.projectKey) return null;
  const pr = asNumber(asRecord(steps.find((s) => s.step === "pr_opened")?.result).number) ?? row.prNumber;
  if (pr === null) return null;
  try {
    const found = await deps.sonar.pullRequestNewIssues(deps.projectKey, pr);
    const originals = originalIssuesOf(steps);
    return found
      .filter((i) => countTargetIssues(originals, [i]) === 0)
      .map((i) => ({ rule: i.rule, message: i.message, line: i.line }));
  } catch {
    return null;
  }
}

/** Distills one candidate lesson per failed attempt the fixer caused. Safe to repeat: known ids are skipped. */
export async function distillLessons(ledger: Ledger, deps: DistillDeps): Promise<DistillLine[]> {
  const known = new Set(listLessons(ledger).map((l) => l.id));
  const lines: DistillLine[] = [];
  for (const row of listDistillOutcomes(ledger)) {
    if (row.verdict !== "REJECT" || row.ruleKey === null || row.reasonCode === null) continue;
    if (!LESSON_REASONS.includes(row.reasonCode)) continue;
    const id = lessonId(row.ruleKey, row.reasonCode, row.itemId, row.attempt);
    if (known.has(id)) continue;
    const source = row.benchOf ?? row.itemId;
    const base = { id, rule: row.ruleKey, reason: row.reasonCode, sources: [source], item: row.itemId, attempt: row.attempt };
    const steps = listSteps(ledger, row.itemId, row.attempt);
    const evidence = failureEvidence(steps, row.reasonCode, await fetchNewIssues(deps, row, steps));
    let answer: LessonAnswer;
    try {
      answer = await deps.ask(buildLessonPrompt(row, evidence));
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
    insertLesson(ledger, {
      id,
      ruleKey: row.ruleKey,
      reasonCode: row.reasonCode,
      text: checked.text,
      sourceItemIds: [source],
      matchText: matchTextOf(row),
    });
    known.add(id);
    recordEvent(ledger, { runId: deps.runId, type: "lesson_distilled", detail: { ...base, ...usage } });
    lines.push({ id, ruleKey: row.ruleKey, reasonCode: row.reasonCode, text: checked.text });
  }
  return lines;
}

export interface LessonQuery {
  ruleKey: string;
  itemId: string;
  benchOf: string | null;
  mode: LessonsMode;
  issueMessages?: string[];
  file?: string;
  context?: string;
}

export interface ScoredLesson extends Lesson {
  score: number;
}

/**
 * Lessons for a rule that look like the code being fixed: filtered by rule, status and leave-one-out,
 * then ranked by BM25 against each lesson's match text. At most 3, each scoring at least half the best hit's score.
 */
export function selectLessons(all: readonly Lesson[], q: LessonQuery): ScoredLesson[] {
  if (q.mode === "off") return [];
  const shown = q.mode === "candidate" ? ["candidate", "promoted"] : ["promoted"];
  const own = new Set([q.itemId, ...(q.benchOf === null ? [] : [q.benchOf])]);
  const pool = all.filter(
    (l) =>
      l.matchText !== null &&
      l.matchText !== "" &&
      l.ruleKey === q.ruleKey &&
      shown.includes(l.status) &&
      !l.sourceItemIds.some((s) => own.has(s)),
  );
  if (pool.length === 0) return [];
  const index = createBm25Index();
  for (const l of pool) index.add(l.id, splitIdentifiers(l.matchText ?? ""));
  const text = splitIdentifiers([q.ruleKey, ...(q.issueMessages ?? []), q.file ?? "", q.context ?? ""].join("\n"));
  const scored = index.scoreWithStatistics(text, new Set(pool.map((l) => l.id)), pool.length);
  if (scored.ceiling <= 0) return [];
  const best = scored.hits.reduce((m, h) => Math.max(m, h.score), 0);
  const byId = new Map(pool.map((l) => [l.id, l]));
  return scored.hits
    .filter((h) => h.score > 0 && h.score >= SHOWN_SCORE_RATIO * best)
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
    .slice(0, MAX_LESSONS_SHOWN)
    .flatMap((h) => {
      const l = byId.get(h.id);
      return l ? [{ ...l, score: h.score }] : [];
    });
}

/** Retires lessons with a note and an event; rows are never deleted. Returns the ids that were not found. */
export function retireLessons(ledger: Ledger, ids: readonly string[], note: string, runId: string | null): string[] {
  const missing: string[] = [];
  for (const id of ids) {
    if (!setLessonStatus(ledger, id, "retired", note)) {
      missing.push(id);
      continue;
    }
    recordEvent(ledger, { runId, type: "lesson_retired", detail: { id, note } });
  }
  return missing;
}
