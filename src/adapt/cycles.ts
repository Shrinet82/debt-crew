import { crewNumber } from "../agents/hints.js";
import { copyId } from "../bench/bench.js";
import { firstFixerStart, listCycleEvents, type Json, type Ledger, type LedgerEvent } from "../ledger/db.js";

/** The id of a cycle's run, also the label and set name of its test. */
export const cycleId = (cycle: number): string => `improve-${cycle}`;

/** The one incomplete reason that ends a cycle: its test compared against guidance no longer in use. */
export const HINT_CHANGED = "hint_in_use_changed";

export const copyIdsOf = (label: string, itemIds: readonly string[]): string[] =>
  itemIds.flatMap((id) => [copyId(id, label, "with"), copyId(id, label, "without")]);

/** What was fixed before the first test launch. */
export interface CyclePlan {
  cycle: number;
  variant: string;
  variantSha256: string;
  variantText: string;
  against: string;
  againstSha256: string;
  againstText: string;
  /** Why the new guidance was written. */
  reason: string;
  testItemIds: string[];
  trainItemIds: string[];
  rule: { MIN_PAIRS: number; MIN_DISCORDANT: number; MIN_EFFECT: number; ALPHA: number };
  fixerModel: string;
  repair: number;
  lessons: string;
  commit: string;
}

export interface CycleDecision {
  status: string;
  verdict: string | null;
  effect: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  b: number;
  c: number;
  p: number | null;
  pHarms: number | null;
  n: number;
}

export interface Cycle {
  cycle: number;
  startedUtc: string;
  plan: CyclePlan | null;
  plannedUtc: string | null;
  firstLaunchUtc: string | null;
  decision: CycleDecision | null;
  skipped: string | null;
  /** The reason of the last `improve_incomplete`, while nothing later settled the cycle. */
  incomplete: string | null;
  /** The variant, also when the cycle ended before a plan. */
  variant: string | null;
  /** True once nothing more will happen to this cycle. */
  closed: boolean;
}

const record = (detail: Json): { [key: string]: Json } =>
  typeof detail === "object" && detail !== null && !Array.isArray(detail) ? detail : {};
const text = (v: Json | undefined): string | null => (typeof v === "string" ? v : null);

function apply(cycle: Cycle, event: LedgerEvent): void {
  const d = record(event.detail);
  switch (event.type) {
    case "improve_written":
      cycle.variant = text(d.variant);
      break;
    case "improve_plan":
      cycle.plan = d as unknown as CyclePlan;
      cycle.plannedUtc = event.tsUtc;
      cycle.variant = cycle.plan.variant;
      cycle.incomplete = null;
      break;
    case "improve_incomplete":
      cycle.incomplete = text(d.reason);
      cycle.closed = cycle.incomplete === HINT_CHANGED;
      break;
    case "improve_decided":
      cycle.decision = d as unknown as CycleDecision;
      cycle.incomplete = null;
      cycle.closed = true;
      break;
    case "improve_skipped":
      cycle.skipped = text(d.reason);
      cycle.incomplete = null;
      cycle.closed = true;
      break;
  }
}

function emptyCycle(runId: string, startedUtc: string): Cycle {
  return {
    cycle: Number(runId.slice("improve-".length)),
    startedUtc,
    plan: null,
    plannedUtc: null,
    firstLaunchUtc: null,
    decision: null,
    skipped: null,
    incomplete: null,
    variant: null,
    closed: false,
  };
}

/** Every cycle, oldest first, read from its events. */
export function listCycles(ledger: Ledger): Cycle[] {
  const cycles = new Map<string, Cycle>();
  for (const event of listCycleEvents(ledger)) {
    const runId = event.runId as string;
    const cycle = cycles.get(runId) ?? emptyCycle(runId, event.tsUtc);
    cycles.set(runId, cycle);
    apply(cycle, event);
  }
  return [...cycles.values()].map((c) =>
    c.plan === null ? c : { ...c, firstLaunchUtc: firstFixerStart(ledger, copyIdsOf(cycleId(c.cycle), c.plan.testItemIds)) },
  );
}

export function outcomeText(c: Cycle): string {
  if (c.decision) {
    if (c.decision.status === "candidate") return `not adopted (${c.decision.verdict ?? "inconclusive"})`;
    return c.decision.status;
  }
  if (c.skipped !== null) return `skipped: ${c.skipped}`;
  if (c.incomplete !== null) return `incomplete: ${c.incomplete}`;
  return "in progress";
}

export const authorOf = (name: string): string =>
  crewNumber(name) === null ? "written by people" : "written by the crew";

/** The one plain sentence that says how a cycle ended. */
export function verdictSentence(c: Cycle): string {
  if (c.decision?.status === "adopted") {
    return `Adopted: the test showed a gain, so the next night uses ${c.variant ?? "the new guidance"}.`;
  }
  if (c.decision?.status === "rejected") return "Not adopted: the test showed that the new guidance does worse.";
  if (c.decision) return "Not adopted: the test did not show a gain.";
  if (c.skipped !== null) return `Not adopted: nothing was tested (${c.skipped}).`;
  if (c.incomplete === HINT_CHANGED) return "Not adopted: the guidance in use changed while the test ran.";
  return `Not adopted: the test is not finished${c.incomplete === null ? "" : ` (${c.incomplete})`}.`;
}
