import { DEFAULT_HINT, isHintName } from "../agents/hints.js";
import { listAdaptations, recordAdaptation, type Adaptation, type Ledger } from "../ledger/db.js";
import { HINT_NAME_PREFIX } from "./gate.js";

export const HINT_PROPOSAL_NOTE =
  "Waiting for evidence. Fixers told to use a possessive-style rewrite with lookahead wrote the (?=(…))\\1 atomic-emulation trick, which SonarQube still flags (NEW_SONAR_ISSUES, GATE_FAILED); one fixer dropped a regex literal's closing / (BUILD_FAIL: Unterminated regexp literal).";

export interface Proposal {
  adaptation: Adaptation;
  created: boolean;
}

const variantOf = (a: Adaptation): unknown =>
  typeof a.params === "object" && a.params !== null && !Array.isArray(a.params) ? a.params.variant : undefined;

/** Registers a candidate prompt hint with no evidence yet; safe to repeat for the same variant. */
export function proposeHint(ledger: Ledger, variant: string): Proposal {
  if (!isHintName(variant) || variant === DEFAULT_HINT) throw new Error(`unknown hint variant: ${variant}`);
  const existing = listAdaptations(ledger).find(
    (a) => a.kind === "prompt_hint" && a.evidenceLabel === null && variantOf(a) === variant,
  );
  if (existing) return { adaptation: existing, created: false };
  recordAdaptation(ledger, {
    kind: "prompt_hint",
    name: `${HINT_NAME_PREFIX} ${variant}`,
    params: { variant },
    status: "candidate",
    evidenceLabel: null,
    verdict: null,
    effect: null,
    ciLow: null,
    ciHigh: null,
    n: null,
    note: HINT_PROPOSAL_NOTE,
  });
  const adaptation = listAdaptations(ledger).find(
    (a) => a.kind === "prompt_hint" && a.evidenceLabel === null && variantOf(a) === variant,
  ) as Adaptation;
  return { adaptation, created: true };
}
