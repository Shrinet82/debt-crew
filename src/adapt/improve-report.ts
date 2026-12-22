import { buildCheckpoint, formatInterval } from "../bench/report.js";
import type { Ledger } from "../ledger/db.js";
import type { BenchPair } from "../memory/bench-stats.js";
import { authorOf, cycleId, outcomeText, verdictSentence, type Cycle } from "./cycles.js";

const show = (v: number | null, digits: number): string => (v === null ? "n/a" : v.toFixed(digits));

const armText = (r: BenchPair["withResult"]): string => {
  if (r === null) return "not run";
  return r.kept ? "kept" : `not kept (${r.reason ?? "no reason"})`;
};

const quoted = (t: string): string[] => ["~~~", t.replaceAll("~~~", "---"), "~~~"];

function planLines(ledger: Ledger, c: Cycle): string[] {
  const plan = c.plan;
  if (plan === null) return [];
  const { stats, pairs } = buildCheckpoint(ledger, cycleId(c.cycle));
  const d = c.decision;
  return [
    `## Old text: ${plan.against}, ${authorOf(plan.against)}`,
    "",
    ...quoted(plan.againstText),
    "",
    `sha256 ${plan.againstSha256}`,
    "",
    `## New text: ${plan.variant}, ${authorOf(plan.variant)}`,
    "",
    ...quoted(plan.variantText),
    "",
    `sha256 ${plan.variantSha256}`,
    "",
    "## Why",
    "",
    plan.reason,
    "",
    "## Learned from",
    "",
    ...plan.trainItemIds.map((id) => `- ${id}`),
    "",
    "## Test",
    "",
    `Plan recorded: ${c.plannedUtc ?? "n/a"}`,
    `First test launch: ${c.firstLaunchUtc ?? "none yet"}`,
    `Fixer model: ${plan.fixerModel}; repair ${plan.repair}; lessons ${plan.lessons}; crew commit ${plan.commit}`,
    `Rule: ${Object.entries(plan.rule).map(([k, v]) => `${k} ${v}`).join(", ")}`,
    "",
    `| item | ${plan.variant} | ${plan.against} |`,
    "| --- | --- | --- |",
    ...pairs.map((p) => `| ${p.itemId} | ${armText(p.withResult)} | ${armText(p.withoutResult)} |`),
    "",
    "## Numbers",
    "",
    ...(d === null
      ? ["No decision, so no numbers are claimed."]
      : [
          `- n (counted pairs): ${d.n}`,
          `- b (only ${plan.variant} kept): ${d.b}`,
          `- c (only ${plan.against} kept): ${d.c}`,
          `- effect: ${show(d.effect, 1)} points (95% interval ${formatInterval(stats)})`,
          `- p (the new text helps): ${show(d.p, 6)}`,
          `- p (the new text harms): ${show(d.pHarms, 6)}`,
        ]),
    "",
  ];
}

/** `improve-report.md`: what a cycle wrote, tested and decided, from the ledger alone. */
export function formatCycleReport(ledger: Ledger, c: Cycle): string {
  return [
    `# Self-improvement cycle ${c.cycle}`,
    "",
    `**${verdictSentence(c)}**`,
    "",
    `Outcome: ${outcomeText(c)}`,
    `Started: ${c.startedUtc}`,
    "",
    ...planLines(ledger, c),
  ].join("\n");
}
