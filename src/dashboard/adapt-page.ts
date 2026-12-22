import { adaptationHeadline, effectText, intervalText } from "../adapt/format.js";
import type { Adaptation } from "../ledger/db.js";
import { badge, html, link, table, time, type Column, type PageParts, type SafeHtml } from "./html.js";
import { col, fit, num, pageHead, panel } from "./parts.js";
import { intervalBar } from "./viz.js";

export const ADAPT_EXPLAINER = "The crew changes how it works only when a benchmark passes a fixed rule.";
export const REPAIR_LATE_RULE_NOTE = "Rule set after this benchmark was seen; later runs test it.";

const KIND_NAMES: Readonly<Record<Adaptation["kind"], string>> = {
  lessons: "lessons",
  repair: "repair",
  prompt_hint: "prompt hint",
};

/** Adopted amber, rejected pale, candidate and retired outlined. */
function statusChip(a: Adaptation): SafeHtml {
  if (a.status === "adopted") return badge("kept", "adopted");
  if (a.status === "rejected") return badge("rejected", "rejected");
  return html`<span class="chip">${a.status}</span>`;
}

function intervalCell(a: Adaptation): SafeHtml {
  if (a.ciLow === null || a.ciHigh === null) return html`<span class="muted">-</span>`;
  const share = a.kind === "repair";
  const bar = intervalBar({
    point: a.effect,
    low: a.ciLow,
    high: a.ciHigh,
    min: share ? 0 : -100,
    max: share ? 1 : 100,
    label: `${a.name} 95% interval ${intervalText(a)}`,
  });
  return html`<span class="stacked"><span class="cellbar">${bar}</span><span class="n">${intervalText(a)}</span></span>`;
}

const COLUMNS: Column<Adaptation>[] = [
  col("decided (UTC)", (a) => (a.decidedUtc === null ? "-" : time(a.decidedUtc)), (a) => a.decidedUtc ?? ""),
  col("kind", (a) => KIND_NAMES[a.kind]),
  col("name", (a) => a.name),
  col("status", statusChip, (a) => a.status),
  col("evidence", (a) => (a.evidenceLabel === null ? "-" : link("/bench", a.evidenceLabel)), (a) => a.evidenceLabel ?? ""),
  col("verdict", (a) =>
    a.kind === "repair" && a.evidenceLabel === "repair1"
      ? html`${a.verdict ?? a.note ?? "-"}<br><span class="small muted">${REPAIR_LATE_RULE_NOTE}</span>`
      : (a.verdict ?? a.note ?? "-"),
  ),
  num("effect", effectText),
  col("95% interval", intervalCell),
  num("n", (a) => a.n ?? "-", (a) => a.n ?? -1),
];

export function adaptPage(rows: readonly Adaptation[]): PageParts {
  const body = fit(
    "adapt",
    html`${pageHead(html`<h1>Self-improvement</h1>`, adaptationHeadline(rows))}
<p class="small muted">${ADAPT_EXPLAINER}</p>
${panel(`Adaptations (${rows.length})`, table(COLUMNS, rows, "No adaptations recorded."))}`,
  );
  return { title: "Self-improvement", active: "adapt", body };
}
