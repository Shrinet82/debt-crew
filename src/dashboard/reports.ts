/** Reports of the live nights: facts per night, a range summary, and the md, csv and json downloads of both. */
import { buildFacts, type ReportFacts } from "../report/facts.js";
import { renderReport } from "../report/template.js";
import type { Ledger } from "../ledger/db.js";
import {
  isKept,
  isTried,
  itemMetrics,
  listRunItemResults,
  listRuns,
  metricsKey,
  rejectionReasons,
  tally,
  type ItemResult,
  type ReasonRow,
  type RunRow,
} from "./data.js";
import { ALL_RANGE, isAll, istDate, type DateRange } from "./range.js";
import { buildUsage } from "./usage.js";

export const REPORT_FORMATS = ["md", "csv", "json"] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

export const NO_NIGHTS = "No nights in this range";

export const isReportFormat = (v: string | null): v is ReportFormat => REPORT_FORMATS.some((f) => f === v);

/** One item worked on a night, as the CSV row and the JSON show it. */
export interface ReportItem {
  night: string;
  runId: string;
  itemId: string;
  /** The rejected item this one retries, or null. */
  retryOf: string | null;
  rule: string;
  file: string;
  verdict: string | null;
  reason: string | null;
  attempts: number;
  pr: number | null;
  timeToFixMs: number | null;
  tokens: number;
  costUsd: number;
  linesChanged: number | null;
}

/** The latest `report_dispatched` event of a night: whether the report was sent to GitHub, and where. */
export interface DispatchStatus {
  ok: boolean;
  repo: string | null;
  error: string | null;
}

export interface NightReport {
  runId: string;
  /** The IST date the night started on. */
  night: string;
  run: RunRow;
  facts: ReportFacts;
  /** The stored summary paragraph, if the reporter kept one. */
  summary: string | null;
  /** The report's GitHub issue dispatch, or null when none was tried. */
  dispatch: DispatchStatus | null;
  /** Estimated cost of every agent's calls in the run. */
  costUsd: number;
  items: ReportItem[];
}

export interface RangeSummary {
  from: string | null;
  to: string | null;
  nights: number;
  tried: number;
  kept: number;
  keptRate: number | null;
  firstTryKept: number;
  firstTryKeptRate: number | null;
  prs: number;
  rejected: number;
  rejectedByReason: ReasonRow[];
  /** Items that needed a repair round. */
  repairs: number;
  /** Items kept after a repair round. */
  repairedKept: number;
  costUsd: number;
}

export interface ReportsData {
  range: DateRange;
  summary: RangeSummary;
  /** Oldest night first. */
  nights: NightReport[];
}

const round6 = (v: number): number => Math.round(v * 1e6) / 1e6;

/** The summary paragraph a `report_summary` event stored, if any. */
function storedSummary(ledger: Ledger, runId: string): string | null {
  const rows = ledger.db
    .prepare("SELECT detail FROM events WHERE run_id = ? AND type = 'report_summary' ORDER BY id DESC")
    .all(runId) as { detail: string | null }[];
  for (const row of rows) {
    try {
      const d = JSON.parse(row.detail ?? "null") as unknown;
      const text = typeof d === "object" && d !== null ? (d as Record<string, unknown>).summary : undefined;
      if (typeof text === "string" && text.trim() !== "") return text.trim();
    } catch {
      continue;
    }
  }
  return null;
}

/** The dispatch status a night's events show: the latest success, else the latest failure, else null. */
export function dispatchStatus(ledger: Ledger, runId: string): DispatchStatus | null {
  const rows = ledger.db
    .prepare("SELECT detail FROM events WHERE run_id = ? AND type = 'report_dispatched' ORDER BY id DESC")
    .all(runId) as { detail: string | null }[];
  const all: DispatchStatus[] = [];
  for (const row of rows) {
    try {
      const d = JSON.parse(row.detail ?? "null") as Record<string, unknown> | null;
      if (typeof d !== "object" || d === null) continue;
      all.push({
        ok: d.ok === true,
        repo: typeof d.repo === "string" ? d.repo : null,
        error: typeof d.error === "string" ? d.error : null,
      });
    } catch {
      continue;
    }
  }
  return all.find((s) => s.ok) ?? all[0] ?? null;
}

const isLiveNight = (r: ItemResult): boolean => isTried(r) && r.benchOf === null;

export function summarize(range: DateRange, nights: readonly NightReport[], results: readonly ItemResult[]): RangeSummary {
  const t = tally(results);
  return {
    from: range.from,
    to: range.to,
    nights: nights.length,
    tried: t.tried,
    kept: t.kept,
    keptRate: t.finalKeptRate,
    firstTryKept: t.firstTryKept,
    firstTryKeptRate: t.firstTryKeptRate,
    prs: results.filter((r) => isKept(r) && r.prNumber !== null).length,
    rejected: t.rejected,
    rejectedByReason: rejectionReasons(results),
    repairs: t.neededRepair,
    repairedKept: t.repairedKept,
    costUsd: round6(nights.reduce((s, n) => s + n.costUsd, 0)),
  };
}

/**
 * The live nights that started in `range` (or only `onlyRun`), oldest first, each with its facts, stored summary,
 * items and estimated cost, and the range summary over them.
 */
export function buildReports(ledger: Ledger, repo: string, range: DateRange, onlyRun?: string): ReportsData {
  const runs = listRuns(ledger, range)
    .filter((r) => r.group === "live" && (onlyRun === undefined || r.runId === onlyRun))
    .reverse();
  const ids = new Set(runs.map((r) => r.runId));
  const results = listRunItemResults(ledger, ["night"], range).filter((r) => ids.has(r.runId) && isLiveNight(r));
  const metrics = itemMetrics(ledger, results);
  const cost = new Map(buildUsage(ledger, repo, "live", null, range).runs.map((r) => [r.runId, r.usage.costUsd]));
  const nights = runs.map((run): NightReport => {
    const night = istDate(run.startedUtc);
    const mine = results.filter((r) => r.runId === run.runId);
    return {
      runId: run.runId,
      night,
      run,
      facts: buildFacts(ledger, run.runId, repo),
      summary: storedSummary(ledger, run.runId),
      dispatch: dispatchStatus(ledger, run.runId),
      costUsd: round6(cost.get(run.runId) ?? 0),
      items: mine.map((r) => {
        const m = metrics.get(metricsKey(r.runId, r.id));
        return {
          night,
          runId: r.runId,
          itemId: r.id,
          retryOf: r.retryOf,
          rule: r.ruleKey,
          file: r.file,
          verdict: r.verdict,
          reason: r.reasonCode,
          attempts: r.attempts,
          pr: r.prNumber,
          timeToFixMs: m?.timeToFixMs ?? null,
          tokens: m?.tokens ?? 0,
          costUsd: round6(m?.usage.costUsd ?? 0),
          linesChanged: r.linesChanged,
        };
      }),
    };
  });
  return { range: isAll(range) ? ALL_RANGE : range, summary: summarize(range, nights, results), nights };
}

const percent = (v: number | null): string => (v === null ? "n/a" : `${(v * 100).toFixed(1)}%`);
const dollars = (v: number): string => `$${v.toFixed(4)}`;

/** A range in words for a title: "2026-12-15 to 2026-12-21", "all nights". */
export function rangeWords(range: DateRange): string {
  if (isAll(range)) return "all nights";
  if (range.from !== null && range.from === range.to) return range.from;
  return `${range.from ?? "the start"} to ${range.to ?? "now"}`;
}

/** The range summary as markdown lines. */
export function summaryLines(s: RangeSummary): string[] {
  return [
    `- Nights: ${s.nights}`,
    `- Items tried: ${s.tried}`,
    `- Items kept: ${s.kept} (kept rate ${percent(s.keptRate)})`,
    `- Kept on the first try: ${s.firstTryKept} (${percent(s.firstTryKeptRate)}); kept in the end: ${s.kept} (${percent(s.keptRate)})`,
    `- Pull requests: ${s.prs}`,
    `- Items rejected: ${s.rejected}`,
    ...s.rejectedByReason.map((r) => `  - ${r.count} x ${r.code}: ${r.sentence}`),
    `- Repairs: ${s.repairs} items needed a repair round, ${s.repairedKept} kept after it`,
    `- Estimated cost: ${dollars(s.costUsd)}`,
  ];
}

/** One night's rendered morning report. */
export const nightMarkdown = (n: NightReport): string => renderReport(n.facts, n.summary);

const demote = (md: string): string => md.replace(/^(#+) /gm, "#$1 ");

/** One combined report: the range summary, then each night's report in date order. */
export function rangeMarkdown(data: ReportsData): string {
  const title = `# Debt Crew report for ${rangeWords(data.range)}\n`;
  if (data.nights.length === 0) return `${title}\n${NO_NIGHTS}.\n`;
  const nights = data.nights.map((n) => `## Night ${n.night}\n\n${demote(nightMarkdown(n))}`);
  return [title, `## Range summary\n\n${summaryLines(data.summary).join("\n")}\n`, ...nights].join("\n");
}

const CSV_HEAD = ["night", "run id", "item id", "retry of", "rule", "file", "final verdict", "reason", "attempts", "PR", "time to fix (s)", "tokens", "cost (USD)", "lines changed"];

/** One CSV cell: formula starters get a leading quote, and quotes, commas and line breaks are escaped. */
export function csvCell(value: string | number | null): string {
  if (value === null) return "";
  let text = String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

const itemRow = (i: ReportItem): (string | number | null)[] => [
  i.night,
  i.runId,
  i.itemId,
  i.retryOf,
  i.rule,
  i.file,
  i.verdict,
  i.reason,
  i.attempts,
  i.pr,
  i.timeToFixMs === null ? null : Math.round(i.timeToFixMs / 1000),
  i.tokens,
  i.costUsd,
  i.linesChanged,
];

/** One row per item worked, nights in date order. */
export function reportCsv(data: ReportsData): string {
  if (data.nights.length === 0) return `${NO_NIGHTS}\r\n`;
  const rows = [CSV_HEAD, ...data.nights.flatMap((n) => n.items.map(itemRow))];
  return `${rows.map((r) => r.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

/** The same data, structured. */
export function reportJson(data: ReportsData): string {
  const body = {
    range: data.range,
    ...(data.nights.length === 0 ? { message: `${NO_NIGHTS}.` } : {}),
    summary: data.summary,
    nights: data.nights.map((n) => ({
      runId: n.runId,
      night: n.night,
      summary: n.summary,
      costUsd: n.costUsd,
      facts: n.facts,
      items: n.items,
    })),
  };
  return `${JSON.stringify(body, null, 2)}\n`;
}

export interface Download {
  filename: string;
  type: string;
  body: string;
}

const TYPES: Readonly<Record<ReportFormat, string>> = {
  md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  json: "application/json; charset=utf-8",
};

const safeName = (text: string): string => text.replace(/[^A-Za-z0-9._-]/g, "_");

/** `debt-crew-report-2026-12-15_2026-12-21.md`; open ends read "start" and "now", no range "all". */
export function rangeFilename(range: DateRange, format: ReportFormat): string {
  const part = isAll(range) ? "all" : `${range.from ?? "start"}_${range.to ?? "now"}`;
  return `debt-crew-report-${part}.${format}`;
}

export const nightFilename = (runId: string, format: ReportFormat): string => `debt-crew-report-${safeName(runId)}.${format}`;

/** A range download; `single` makes a markdown download of one night that night's own report. */
export function download(data: ReportsData, format: ReportFormat, filename: string, single = false): Download {
  const only = single && data.nights.length === 1 ? data.nights[0] : undefined;
  const md = only === undefined ? rangeMarkdown(data) : nightMarkdown(only);
  const body = format === "md" ? md : format === "csv" ? reportCsv(data) : reportJson(data);
  return { filename, type: TYPES[format], body };
}

/** The Content-Disposition value for a download. */
export const dispositionOf = (filename: string): string => `attachment; filename="${filename}"`;
