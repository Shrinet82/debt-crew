import { authorOf, outcomeText, verdictSentence, type Cycle } from "../adapt/cycles.js";
import { adaptationHeadline, effectText, intervalText } from "../adapt/format.js";
import type { Adaptation } from "../ledger/db.js";
import { badge, html, idLink, itemHref, link, table, time, type Column, type PageParts, type SafeHtml } from "./html.js";
import { card, col, fit, flow, num, pageHead, panel } from "./parts.js";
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

const signed = (v: number): string => `${v.toFixed(1)}`;

function cycleEffect(c: Cycle): string {
  const d = c.decision;
  if (d === null || d.effect === null) return "-";
  const interval = d.ciLow === null || d.ciHigh === null ? "" : ` (${signed(d.ciLow)} to ${signed(d.ciHigh)})`;
  return `${signed(d.effect)} points${interval}`;
}

const CYCLE_COLUMNS: Column<Cycle>[] = [
  num("cycle", (c) => link(`#cycle-${c.cycle}`, c.cycle), (c) => c.cycle),
  col("date (UTC)", (c) => time(c.startedUtc), (c) => c.startedUtc),
  col("variant", (c) => c.variant ?? "-"),
  col("outcome", outcomeText),
  num("n", (c) => c.decision?.n ?? "-", (c) => c.decision?.n ?? -1),
  col("b / c", (c) => (c.decision === null ? "-" : `${c.decision.b} / ${c.decision.c}`)),
  num("p", (c) => c.decision?.p?.toFixed(4) ?? "-", (c) => c.decision?.p ?? 2),
  col("effect (95% interval)", cycleEffect),
];

const hintText = (title: string, name: string, text: string): SafeHtml =>
  html`<h3>${title}: ${name}, ${authorOf(name)}</h3><p>${text}</p>`;

const itemList = (title: string, ids: readonly string[]): SafeHtml =>
  html`<p class="small">${title} (${ids.length}): ${ids.map((id) => html`${idLink(itemHref(id), id)} `)}</p>`;

function cycleBody(c: Cycle): SafeHtml {
  const plan = c.plan;
  if (plan === null) return html`<p>${verdictSentence(c)}</p>`;
  return html`<p>${verdictSentence(c)}</p>
${hintText("Old text", plan.against, plan.againstText)}
${hintText("New text", plan.variant, plan.variantText)}
<p><span class="muted">Why:</span> ${plan.reason}</p>
${itemList("Learned from", plan.trainItemIds)}
${itemList("Tested on", plan.testItemIds)}
<p class="small">Plan recorded ${time(c.plannedUtc)} · first test launch ${time(c.firstLaunchUtc)}</p>`;
}

function cycleCard(cycles: readonly Cycle[]): SafeHtml {
  const newest = [...cycles].reverse();
  const opened = newest.map(
    (c) => html`<details id="cycle-${c.cycle}"><summary>Cycle ${c.cycle}: texts, reason and items</summary>${cycleBody(c)}</details>`,
  );
  return card(`Cycles (${cycles.length})`, html`${table(CYCLE_COLUMNS, newest, "No cycles yet.")}${opened}`);
}

export function adaptPage(rows: readonly Adaptation[], cycles: readonly Cycle[] = []): PageParts {
  const head = html`${pageHead(html`<h1>Self-improvement</h1>`, adaptationHeadline(rows))}
<p class="small muted">${ADAPT_EXPLAINER}</p>`;
  const adaptations = panel(`Adaptations (${rows.length})`, table(COLUMNS, rows, "No adaptations recorded."));
  const body =
    cycles.length === 0 ? fit("adapt", html`${head}\n${adaptations}`) : flow("adapt", html`${head}\n${cycleCard(cycles)}${adaptations}`);
  return { title: "Self-improvement", active: "adapt", body };
}
