import { attr, html, idLink, searchText, type PageParts, type SafeHtml } from "./html.js";
import { col, fit, listPanel, num, pageHead } from "./parts.js";
import { rangeQuery, type DateRange } from "./range.js";
import { NO_NIGHTS, REPORT_FORMATS, nightMarkdown, type NightReport, type ReportsData } from "./reports.js";
import { usd } from "./viz.js";

const FORMAT_LABELS: Readonly<Record<(typeof REPORT_FORMATS)[number], string>> = { md: "Markdown (.md)", csv: "CSV (.csv)", json: "JSON (.json)" };

export const reportHref = (runId: string): string => `/reports/${encodeURIComponent(runId)}`;

/** The link of a range download. */
export function downloadHref(range: DateRange, format: string): string {
  const r = rangeQuery(range);
  return `/reports/download?${r === "" ? "" : `${r}&`}format=${format}`;
}

const newChip = html`<span class="chip new">new</span>`;

const columns = (unseen: ReadonlySet<string>) => [
  col("night (IST)", (n: NightReport) => n.night, (n) => n.night),
  col("run", (n: NightReport) => html`${idLink(reportHref(n.runId), n.runId)}${unseen.has(n.runId) ? newChip : ""}`, (n) => n.runId),
  num("kept / tried", (n: NightReport) => `${n.facts.itemsKept} / ${n.facts.itemsTried}`, (n) => n.facts.itemsKept),
  num("PRs", (n: NightReport) => n.facts.keptPrs.length, (n) => n.facts.keptPrs.length),
  num("rejected", (n: NightReport) => n.facts.itemsRejected, (n) => n.facts.itemsRejected),
  num("repairs", (n: NightReport) => n.facts.itemsRepaired, (n) => n.facts.itemsRepaired),
  num("est. cost", (n: NightReport) => usd(n.costUsd), (n) => n.costUsd),
];

const emptyCard = html`<section class="card"><p class="empty">${NO_NIGHTS}.</p></section>`;

/** The Reports page: the nights of the range, newest first, with the range download. */
export function reportsPage(data: ReportsData, unseen: ReadonlySet<string>, query = ""): PageParts {
  const nights = [...data.nights].reverse();
  const links = REPORT_FORMATS.map((f) => html`<a class="btn${f === "md" ? " primary" : ""}" href="${downloadHref(data.range, f)}" download data-download="${f}">Download ${FORMAT_LABELS[f]}</a>`);
  const list =
    nights.length === 0
      ? emptyCard
      : listPanel({
          id: "reports",
          title: "Nights",
          columns: columns(unseen),
          sections: [{ rows: nights }],
          text: (n) => searchText(n.night, n.runId),
          query,
          empty: NO_NIGHTS,
          searchLabel: "Search nights by date or run id",
          cls: "card grow",
        });
  const body = fit("runs", html`${pageHead(html`<h1>Reports</h1>`, `${nights.length} nights, newest first`, html`<div class="downloads">${links}</div>`)}
${list}`);
  return { title: "Reports", active: "reports", body, ranged: true };
}

/** One night's rendered morning report with its downloads. */
export function reportPage(n: NightReport): PageParts {
  const links = REPORT_FORMATS.map((f): SafeHtml => html`<a class="btn" href="/reports/download?run=${encodeURIComponent(n.runId)}&amp;format=${f}"${attr("download", "")}>${FORMAT_LABELS[f]}</a>`);
  const body = html`${pageHead(html`<h1 class="mono">${n.runId}</h1>`, `Night of ${n.night}`, html`<div class="downloads">${links}</div>`)}
<section class="card"><pre class="report">${nightMarkdown(n)}</pre></section>`;
  return {
    title: n.runId,
    active: "reports",
    body,
    crumbs: [{ label: "Reports", href: "/reports" }, { label: n.runId }],
  };
}
