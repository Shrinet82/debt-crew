import type { ReasonCode } from "./reasons.js";

export interface TirionOutcome {
  exitCode: number | null;
  signal: string | null;
  elapsedMs: number;
  timeoutSeconds: number;
  classification?: string | null;
  hasDiff: boolean;
}

export type TirionAction =
  | { kind: "continue" }
  | { kind: "retry_once" }
  | { kind: "end"; reasonCode: ReasonCode }
  | { kind: "misconfigured" };

const MISCONFIGURED_EXITS = new Set([2, 3, 126, 127]);

export function classifyTirion(o: TirionOutcome): TirionAction {
  if (o.elapsedMs >= o.timeoutSeconds * 1000) return { kind: "end", reasonCode: "TIRION_TIMEOUT" };
  if (o.exitCode === 0 && o.signal === null) {
    return o.hasDiff ? { kind: "continue" } : { kind: "end", reasonCode: "TIRION_NO_CHANGE" };
  }
  if (o.classification === "permission_fail") return { kind: "end", reasonCode: "NEEDS_PERMISSION" };
  if (o.signal === null && o.exitCode === 75) return { kind: "retry_once" };
  if (o.signal === null && o.exitCode !== null && MISCONFIGURED_EXITS.has(o.exitCode)) {
    return { kind: "misconfigured" };
  }
  return { kind: "end", reasonCode: "TIRION_FAILED" };
}
