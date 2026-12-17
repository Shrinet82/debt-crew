import type { StepContext } from "../crew/attempt.js";
import { runStep } from "../crew/step.js";
import { getItem, recordEvent, type Json } from "../ledger/db.js";
import { retrieveExamples, type MemoryIndex, type RetrievedExample } from "./retrieve.js";

export interface StoredMemory {
  snapshot: string;
  examples: RetrievedExample[];
  withMemory: boolean;
  withheld?: RetrievedExample[];
}

export interface MemoryStepInput {
  memoryIndex?: MemoryIndex;
  withMemory: boolean;
  ruleKey: string;
  file: string;
  issueMessages: string[];
  context: string;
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
      const stored: StoredMemory = {
        snapshot: input.memoryIndex?.snapshot ?? "",
        examples: input.withMemory ? retrieved : [],
        withMemory: input.withMemory,
        ...(input.withMemory ? {} : { withheld: retrieved }),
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
