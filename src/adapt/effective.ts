import { hasAdopted, type Ledger } from "../ledger/db.js";

export interface RepairSettings {
  maxRounds: number;
  requireAdoption?: boolean | undefined;
}

/** Repair rounds a night uses: the configured ceiling when a repair adaptation is adopted, else 0; the config value alone when adoption is not required. */
export function effectiveRepairRounds(ledger: Ledger, repair: RepairSettings): number {
  if (repair.requireAdoption === false) return repair.maxRounds;
  return hasAdopted(ledger, "repair") ? repair.maxRounds : 0;
}
