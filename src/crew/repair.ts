import { getStep, hasAttemptSteps, listOutcomes, recordEvent, type Ledger } from "../ledger/db.js";
import { runAttempt, type AttemptDeps, type AttemptOptions } from "./attempt.js";
import { asRecord, asString } from "./pure.js";

/** Reasons the fixer caused and may repair with one more try on top of its failed commit. */
export const REPAIRABLE_REASONS: readonly string[] = [
  "BUILD_FAIL",
  "LINT_FAIL",
  "TEST_FAIL",
  "NEW_SONAR_ISSUES",
  "GATE_FAILED",
  "TARGET_ISSUE_PRESENT",
  "SUPPRESSION_ADDED",
];

export const FIRST_ATTEMPT = 1;

export function isRepairable(reasonCode: string | null | undefined): boolean {
  return typeof reasonCode === "string" && REPAIRABLE_REASONS.includes(reasonCode);
}

export interface AttemptState {
  /** The attempt that has just run (1 for the first fix). */
  attempt: number;
  /** Its verdict, or null when it wrote no outcome. */
  verdict: string | null;
  reasonCode: string | null;
  /** True when the next attempt already has steps in the ledger. */
  nextStarted: boolean;
}

export type RepairDecision = { kind: "replay"; attempt: number } | { kind: "repair"; attempt: number } | { kind: "stop" };

/**
 * What to do after an attempt, from ledger state alone. A next attempt that has started is always
 * replayed; a new repair round needs a repairable rejection, a round left and `canStart()`.
 */
export function decideNext(state: AttemptState, maxRounds: number, canStart: () => boolean): RepairDecision {
  const next = state.attempt + 1;
  if (state.nextStarted) return { kind: "replay", attempt: next };
  if (state.verdict !== "REJECT" || !isRepairable(state.reasonCode)) return { kind: "stop" };
  if (state.attempt - FIRST_ATTEMPT >= maxRounds) return { kind: "stop" };
  if (!canStart()) return { kind: "stop" };
  return { kind: "repair", attempt: next };
}

/** The sha a repair attempt starts from: the fix commit of the attempt before it, or null. */
export function previousFixSha(ledger: Ledger, itemId: string, attempt: number): string | null {
  if (attempt <= FIRST_ATTEMPT) return null;
  const fixed = asRecord(getStep(ledger, { itemId, attempt: attempt - 1, step: "fixed" })?.result);
  return fixed.ok === true ? asString(fixed.sha) : null;
}

export interface ItemRunOptions extends AttemptOptions {
  maxRounds: number;
  /** Whether a new repair round may start now (window and fixer budget). */
  canStartRepair: () => boolean;
}

export interface ItemTarget {
  itemId: string;
  runId: string | null;
}

function repairEventRecorded(ledger: Ledger, itemId: string, attempt: number): boolean {
  return (
    ledger.db
      .prepare("SELECT 1 AS one FROM events WHERE type = 'repair_started' AND item_id = ? AND attempt = ? LIMIT 1")
      .get(itemId, attempt) !== undefined
  );
}

/**
 * Runs the first attempt of an item, then repair rounds while the decision allows.
 * Safe to repeat: finished attempts replay from the ledger. Returns the last attempt run.
 */
export async function runItemAttempts(
  ledger: Ledger,
  deps: AttemptDeps,
  target: ItemTarget,
  options: ItemRunOptions,
): Promise<number> {
  const { itemId, runId } = target;
  let attempt = FIRST_ATTEMPT;
  for (;;) {
    await runAttempt(ledger, deps, { itemId, attempt, runId }, options);
    const outcome = listOutcomes(ledger, itemId).find((o) => o.attempt === attempt);
    const decision = decideNext(
      {
        attempt,
        verdict: outcome?.verdict ?? null,
        reasonCode: outcome?.reasonCode ?? null,
        nextStarted: hasAttemptSteps(ledger, itemId, attempt + 1),
      },
      options.maxRounds,
      options.canStartRepair,
    );
    if (decision.kind === "stop") return attempt;
    if (decision.kind === "repair" && !repairEventRecorded(ledger, itemId, decision.attempt)) {
      recordEvent(ledger, {
        runId,
        type: "repair_started",
        itemId,
        attempt: decision.attempt,
        detail: { previousAttempt: attempt, previousReason: outcome?.reasonCode ?? null },
      });
    }
    attempt = decision.attempt;
  }
}

/** The last attempt (1 or more) with an outcome, or null. */
export function lastOutcomeAttempt(ledger: Ledger, itemId: string): number | null {
  const attempts = listOutcomes(ledger, itemId)
    .map((o) => o.attempt)
    .filter((a) => a >= FIRST_ATTEMPT);
  return attempts.length === 0 ? null : Math.max(...attempts);
}
