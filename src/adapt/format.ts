import type { Adaptation } from "../ledger/db.js";

const pct = (v: number | null): string => (v === null ? "-" : `${(v * 100).toFixed(1)}%`);

/** The effect as shown: a rate for repair, points for lessons. */
export function effectText(a: Adaptation): string {
  if (a.effect === null) return "-";
  return a.kind === "repair" ? pct(a.effect) : `${a.effect.toFixed(1)} points`;
}

export function intervalText(a: Adaptation): string {
  if (a.ciLow === null || a.ciHigh === null) return "-";
  return a.kind === "repair" ? `${pct(a.ciLow)} to ${pct(a.ciHigh)}` : `${a.ciLow.toFixed(1)} to ${a.ciHigh.toFixed(1)} points`;
}

/** A line built from the table: how many adopted, and the others by status. */
export function adaptationHeadline(rows: readonly Adaptation[]): string {
  if (rows.length === 0) return "No adaptations recorded.";
  const of = (kind: Adaptation["kind"]) => rows.filter((r) => r.kind === kind);
  const adopted = rows.filter((r) => r.status === "adopted").length;
  const parts = [`${adopted} ${adopted === 1 ? "change" : "changes"} adopted`];
  const rejected = rows.filter((r) => r.status === "rejected").length;
  if (rejected > 0) parts.push(`${rejected} rejected`);
  for (const a of of("lessons").filter((r) => r.status === "candidate").slice(0, 1)) {
    parts.push(`lessons kept as candidate (${a.verdict ?? "no verdict"})`);
  }
  const waiting = rows.filter((r) => r.status === "candidate" && r.kind !== "lessons").length;
  if (waiting > 0) parts.push(`${waiting} waiting for evidence`);
  return parts.join(", ");
}

export function formatAdaptationTable(rows: readonly Adaptation[]): string {
  if (rows.length === 0) return "No adaptations recorded.\n";
  const lines = rows.map(
    (a) =>
      [a.id, a.kind, a.name, a.status, a.evidenceLabel ?? "-", a.verdict ?? "-", effectText(a), intervalText(a), a.n ?? "-", a.decidedUtc ?? "-"].join("\t"),
  );
  return `${["id", "kind", "name", "status", "label", "verdict", "effect", "95% interval", "n", "decided"].join("\t")}\n${lines.join("\n")}\n`;
}
