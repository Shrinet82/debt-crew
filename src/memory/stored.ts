import type { StepContext } from "../crew/attempt.js";
import { runStep } from "../crew/step.js";
import { getItem, listLessons, recordEvent, type Json } from "../ledger/db.js";
import { selectLessons, type LessonsMode } from "./lessons.js";
import { retrieveExamples, type MemoryIndex, type RetrievedExample } from "./retrieve.js";

export interface StoredMemory {
  snapshot: string;
  examples: RetrievedExample[];
  withMemory: boolean;
  withheld?: RetrievedExample[];
  lessonIds?: string[];
  lessonScores?: LessonScore[];
  withheldLessonIds?: string[];
  withheldLessonScores?: LessonScore[];
}

export interface LessonScore {
  id: string;
  score: number;
}

export interface MemoryStepInput {
  memoryIndex?: MemoryIndex;
  withMemory: boolean;
  ruleKey: string;
  file: string;
  issueMessages: string[];
  context: string;
  lessonContext?: string;
  lessonsMode?: LessonsMode;
}

/** Runs retrieval once per (item, attempt); a replay returns the stored result. */
export async function runMemoryStep(ctx: StepContext, input: MemoryStepInput): Promise<StoredMemory> {
  const result = await runStep(
    ctx.ledger,
    { itemId: ctx.itemId, attempt: ctx.attempt, step: "memory", runId: ctx.runId },
    () => {
      const benchOf = getItem(ctx.ledger, ctx.itemId)?.benchOf ?? null;
      const retrieved = input.memoryIndex
        ? retrieveExamples(input.memoryIndex, {
            itemId: ctx.itemId,
            ruleKey: input.ruleKey,
            issueMessages: input.issueMessages,
            file: input.file,
            context: input.context,
            excludeItemIds: benchOf === null ? [] : [benchOf],
          })
        : [];
      const chosen = selectLessons(listLessons(ctx.ledger), {
        ruleKey: input.ruleKey,
        itemId: ctx.itemId,
        benchOf,
        mode: input.lessonsMode ?? "off",
        issueMessages: input.issueMessages,
        file: input.file,
        context: input.lessonContext ?? input.context,
      });
      const lessonIds = chosen.map((l) => l.id);
      const lessonScores = chosen.map((l) => ({ id: l.id, score: l.score }));
      const stored: StoredMemory = {
        snapshot: input.memoryIndex?.snapshot ?? "",
        examples: input.withMemory ? retrieved : [],
        withMemory: input.withMemory,
        ...(input.withMemory ? {} : { withheld: retrieved }),
        ...(lessonIds.length === 0
          ? {}
          : input.withMemory
            ? { lessonIds, lessonScores }
            : { withheldLessonIds: lessonIds, withheldLessonScores: lessonScores }),
      };
      recordEvent(ctx.ledger, {
        runId: ctx.runId,
        type: "memory_retrieved",
        itemId: ctx.itemId,
        attempt: ctx.attempt,
        detail: stored as unknown as Json,
      });
      return { result: stored as unknown as Json };
    },
  );
  return result as unknown as StoredMemory;
}
