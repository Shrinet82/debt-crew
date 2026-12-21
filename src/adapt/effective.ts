import { DEFAULT_HINT, isHintName } from "../agents/hints.js";
import { hasAdopted, listAdaptations, type Ledger } from "../ledger/db.js";

/** The hint a night uses: the variant of the latest adopted prompt hint adaptation, else the baseline. */
export function effectiveHint(ledger: Ledger): string {
  const latest = listAdaptations(ledger).find((a) => a.kind === "prompt_hint" && a.status === "adopted");
  const params = latest?.params;
  const variant = typeof params === "object" && params !== null && !Array.isArray(params) ? params.variant : undefined;
  return isHintName(variant) ? variant : DEFAULT_HINT;
}

export interface RepairSettings {
  maxRounds: number;
  requireAdoption?: boolean | undefined;
}

/** Repair rounds a night uses: the configured ceiling when a repair adaptation is adopted, else 0; the config value alone when adoption is not required. */
export function effectiveRepairRounds(ledger: Ledger, repair: RepairSettings): number {
  if (repair.requireAdoption === false) return repair.maxRounds;
  return hasAdopted(ledger, "repair") ? repair.maxRounds : 0;
}
