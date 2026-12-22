import { crewNumber, DEFAULT_HINT, HINTS, isHintName } from "../agents/hints.js";
import { hasAdopted, listAdaptations, type Adaptation, type Json, type Ledger } from "../ledger/db.js";

/** The params of an adaptation as an object; empty when it has none. */
export function paramsOf(a: Pick<Adaptation, "params">): { [key: string]: Json } {
  return typeof a.params === "object" && a.params !== null && !Array.isArray(a.params) ? a.params : {};
}

/** The row holding a crew hint's text: an adopted one when there is one, else the newest. */
export function crewHintRow(ledger: Ledger, name: string): Adaptation | null {
  if (crewNumber(name) === null) return null;
  const rows = listAdaptations(ledger).filter((a) => {
    const p = paramsOf(a);
    return a.kind === "prompt_hint" && p.variant === name && typeof p.text === "string" && p.text !== "";
  });
  return rows.find((a) => a.status === "adopted") ?? rows[0] ?? null;
}

export interface ResolvedHint {
  name: string;
  text: string;
}

/** A hint name as name and text: static names from the code, `crew-<n>` from the ledger, else the baseline. */
export function resolveHint(ledger: Ledger, name: string | undefined): ResolvedHint {
  if (isHintName(name)) return { name, text: HINTS[name] };
  const row = name === undefined ? null : crewHintRow(ledger, name);
  if (row) return { name: name as string, text: paramsOf(row).text as string };
  return { name: DEFAULT_HINT, text: HINTS[DEFAULT_HINT] };
}

/** The hint a night uses: the variant of the latest adopted prompt hint adaptation, else the baseline. */
export function effectiveHint(ledger: Ledger): string {
  const latest = listAdaptations(ledger).find((a) => a.kind === "prompt_hint" && a.status === "adopted");
  const variant = latest ? paramsOf(latest).variant : undefined;
  return resolveHint(ledger, typeof variant === "string" ? variant : undefined).name;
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
