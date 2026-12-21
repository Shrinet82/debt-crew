import { tokensOf, type Scope } from "./data.js";
import { html, idLink, itemHref, pct, prLink, retryNote, runHref, searchText, table, verdictBadge, verdictWord, type Column, type PageParts, type SafeHtml } from "./html.js";
import { col, DASH, fit, kpi, listPanel, metricColumns, num, pageHead, panel, reasonCell, segmented } from "./parts.js";
import { keptAttempt, type AgentUsage, type AttemptTokens, type RunUsage, type Spender, type Usage } from "./usage.js";
import { compact, dotStrip, hbars, legend, median, pathText, usd, type HBar } from "./viz.js";

const NOT_RECORDED = html`<span class="muted">not recorded</span>`;
const NO_USAGE = "No model usage recorded.";

const scopeWords = (scope: Scope): string => (scope === "live" ? "live runs" : "live and bench runs");

function kpis(u: Usage): SafeHtml {
  const s = u.summary;
  const estimate = s.billing.includes("subscription") ? `subscription covered ${usd(s.subscriptionCoveredUsd)}` : "local estimate";
  const covered = u.chat === null ? estimate : `${estimate} · chat ${usd(u.chat.costUsd)} (all time)`;
  return html`<div class="kpis">${kpi("total tokens", compact(s.tokens), { hero: true, sub: "input + output" })}
${kpi("estimated cost", usd(s.costUsd), { sub: covered })}
${kpi("cost per kept fix", usd(s.costPerKeptFix), { sub: `${s.keptFixes} kept fixes` })}
${kpi("tokens per attempt", compact(s.tokensPerAttemptMean), { sub: `mean · p90 ${compact(s.tokensPerAttemptP90)} · ${s.attempts} attempts` })}
${kpi("cache hit share", pct(s.cacheShare), { sub: "cached ÷ input" })}</div>`;
}

const agentNum = (head: string, value: (a: AgentUsage) => number, format: (v: number) => string = compact): Column<AgentUsage> =>
  num(head, (a) => (a.recorded ? format(value(a)) : DASH));

const AGENT_COLUMNS: Column<AgentUsage>[] = [
  col("agent", (a) => a.label),
  col("model", (a) => {
    if (!a.recorded) return html`<span class="muted" title="${a.note ?? ""}">not recorded</span>`;
    return a.models.length === 0 ? DASH : html`<span class="mono">${a.models.join(", ")}</span>`;
  }),
  num("calls", (a) => (a.recorded ? a.calls : NOT_RECORDED)),
  agentNum("input", (a) => a.inputTokens),
  agentNum("cached input", (a) => a.cachedInputTokens),
  agentNum("output", (a) => a.outputTokens),
  agentNum("reasoning", (a) => a.reasoningTokens),
  { ...agentNum("est. cost", (a) => a.costUsd, usd), title: "A local estimate from list prices, not a bill." },
];

const runLabel = (r: RunUsage): SafeHtml => idLink(runHref(r.runId), r.runId);

function tokensChart(runs: readonly RunUsage[]): SafeHtml {
  const rows: HBar[] = runs
    .filter((r) => r.usage.calls > 0)
    .map((r) => ({
      label: runLabel(r),
      title: r.runId,
      segments: [
        { value: Math.max(0, r.usage.inputTokens - r.usage.cachedInputTokens), tone: "solid" },
        { value: r.usage.cachedInputTokens, tone: "pale" },
        { value: r.usage.outputTokens, tone: "striped" },
      ],
      note: compact(tokensOf(r.usage)),
    }));
  return hbars(rows, NO_USAGE);
}

const TOKEN_LEGEND = legend([
  ["solid", "input, not cached"],
  ["pale", "cached input"],
  ["striped", "output"],
]);

function costChart(runs: readonly RunUsage[]): SafeHtml {
  const rows: HBar[] = runs
    .filter((r) => r.usage.calls > 0)
    .map((r) => ({
      label: runLabel(r),
      title: r.runId,
      segments: [{ value: r.costPerKeptFix ?? 0, tone: "solid" }],
      note: r.costPerKeptFix === null ? "no kept fix" : usd(r.costPerKeptFix),
    }));
  return hbars(rows, NO_USAGE);
}

function attemptsPlot(attempts: readonly AttemptTokens[]): SafeHtml {
  const decided = attempts.filter((a) => a.verdict !== null);
  if (decided.length === 0) return html`<p class="empty">No decided attempts with usage yet.</p>`;
  const max = Math.max(1, ...decided.map((a) => a.tokens));
  const groups = [
    { tone: "kept", label: "kept", values: decided.filter(keptAttempt).map((a) => a.tokens) },
    { tone: "rejected", label: "rejected", values: decided.filter((a) => !keptAttempt(a)).map((a) => a.tokens) },
  ] as const;
  const rows = groups.map((g) => {
    const mid = median(g.values);
    const note = g.values.length === 0 ? "none" : `${g.values.length} · median ${compact(mid)}`;
    return html`<li><span class="l">${g.label}</span>${dotStrip(g.values, max, g.tone, `${g.label} attempts: ${note} tokens`)}<span class="n">${note}</span></li>`;
  });
  return html`<div class="figure">${legend([
    ["kept", "kept attempt"],
    ["rejected", "rejected attempt"],
  ])}<ul class="dotplot">${rows}</ul><p class="small muted">Fixer tokens per attempt, 0 to ${compact(max)}; the dark mark is the median.</p></div>`;
}

function budgetChart(runs: readonly RunUsage[]): SafeHtml {
  const rows: HBar[] = runs.flatMap((r) => {
    if (r.runsUsed === null) return [];
    const used = r.runsUsed;
    const segments: HBar["segments"] = [{ value: used, tone: "solid" }];
    if (r.budget !== null) segments.push({ value: Math.max(0, r.budget - used), tone: "pale" });
    return [{ label: runLabel(r), title: r.runId, segments, note: r.budget === null ? `${used} used` : `${used} / ${r.budget}` }];
  });
  return html`${hbars(rows, "No fixer launches recorded.")}<p class="small muted">Budgets are known for bench runs; a night's budget is not in the ledger.</p>`;
}

const spenderReason = (s: Spender): string | null => (s.verdict === "KEEP" ? null : s.reasonCode);

function spenders(list: readonly Spender[], query: string): SafeHtml {
  return listPanel<Spender>({
    id: "spenders",
    title: "Top spenders",
    columns: [
      col("final", (s) => verdictBadge(s.verdict, s.attempts), (s) => verdictWord(s.verdict, s.attempts)),
      col("item", (s) => html`${idLink(itemHref(s.id), s.id)}${retryNote(s.retryOf)}`, (s) => s.id),
      col("run", (s) => idLink(runHref(s.runId), s.runId), (s) => s.runId),
      col("rule", (s) => html`<code>${s.ruleKey}</code>`, (s) => s.ruleKey),
      col("file", (s) => pathText(s.file), (s) => s.file),
      num("attempts", (s) => s.attempts, (s) => s.attempts),
      col("reason", (s) => reasonCell(spenderReason(s)), spenderReason),
      num("PR", (s) => prLink(s.prNumber, s.prUrl), (s) => s.prNumber),
      ...metricColumns(list, (s) => s.metrics),
    ],
    sections: [{ rows: list }],
    text: (s) => searchText(s.id, s.ruleKey, s.file, spenderReason(s), s.prNumber === null ? null : `#${s.prNumber}`),
    query,
    empty: "No items tried yet.",
    searchLabel: "Search items by id, rule, file, reason or PR",
    cls: "card grow2 min200",
  });
}

/** The agents and usage page: token use and estimated cost per agent, run, attempt and item. */
export function usagePage(u: Usage, query = ""): PageParts {
  const meta = `Token use and estimated cost of the agents in ${scopeWords(u.scope)}, from the ledger.`;
  const body = fit(
    "usage",
    html`${pageHead(html`<h1>Agents and usage</h1>`, meta, segmented("/usage", u.scope))}
${kpis(u)}
${panel("Per agent", table(AGENT_COLUMNS, u.agents))}
<div class="row2 grow min200">${panel("Tokens per run", tokensChart(u.runs), TOKEN_LEGEND)}${panel("Tokens per attempt", attemptsPlot(u.attempts))}</div>
<div class="row2 grow min200">${panel("Cost per kept fix", costChart(u.runs), legend([["solid", "estimated cost ÷ kept fixes"]]))}${panel(
      "Fixer budget per run",
      budgetChart(u.runs),
      legend([
        ["solid", "launches used"],
        ["pale", "budget left"],
      ]),
    )}</div>
${spenders(u.spenders, query)}`,
  );
  return { title: "Usage", active: "usage", crumbs: [{ label: "Agents and usage" }], body };
}
