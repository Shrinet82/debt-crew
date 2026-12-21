import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";
import { writeSummary } from "../agents/reporter.js";
import type { Prices } from "../agents/dispatcher.js";
import { listEvents, recordEvent, type Ledger } from "../ledger/db.js";
import { postToDiscord, type DiscordResult } from "./discord.js";
import { buildFacts } from "./facts.js";
import { dispatchReport } from "./github-issue.js";
import { renderReport } from "./template.js";

export interface ReportDeps {
  provider: ModelProvider;
  modelId: string;
  prices: Prices;
  repo: string;
  webhookUrl?: string;
  fetchFn?: typeof fetch;
  /** Opens a GitHub issue through a repository dispatch; off when absent. */
  notify?: { repo: string; token: string };
}

export type DispatchState = "sent" | "failed" | "skipped_done" | "skipped_unset";

/** True when a `report_dispatched` event with `ok: true` is already in the ledger for the run. */
export function wasDispatched(ledger: Ledger, runId: string): boolean {
  return listEvents(ledger, runId).some((e) => {
    if (e.type !== "report_dispatched") return false;
    const d = e.detail;
    return typeof d === "object" && d !== null && !Array.isArray(d) && d.ok === true;
  });
}

/** Sends one night's report as a dispatch and records the outcome. Never throws; a failure is only an event. */
export async function sendDispatch(
  ledger: Ledger,
  runId: string,
  report: string,
  deps: Pick<ReportDeps, "notify" | "fetchFn">,
  force = false,
): Promise<DispatchState> {
  if (!deps.notify) return "skipped_unset";
  try {
    if (!force && wasDispatched(ledger, runId)) return "skipped_done";
    const { repo, token } = deps.notify;
    const r = await dispatchReport(repo, token, runId, report, deps.fetchFn);
    recordEvent(ledger, {
      runId,
      type: "report_dispatched",
      detail: { ok: r.ok, status: r.status ?? null, error: r.error ?? null, repo },
    });
    return r.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

/** Re-sends one night's existing report.md; "missing" when there is none. */
export async function resendReport(
  ledger: Ledger,
  nightshiftDir: string,
  runId: string,
  notify: ReportDeps["notify"],
  force = false,
  fetchFn?: typeof fetch,
): Promise<DispatchState | "missing"> {
  const path = join(nightshiftDir, "runs", runId, "report.md");
  if (!existsSync(path)) return "missing";
  return sendDispatch(ledger, runId, readFileSync(path, "utf8"), { notify, fetchFn }, force);
}

/** The latest night run without a report.md, or null. */
export function latestUnreportedRun(ledger: Ledger, nightshiftDir: string): string | null {
  const rows = ledger.db
    .prepare("SELECT run_id FROM runs WHERE run_id LIKE 'night-%' ORDER BY started_utc DESC, rowid DESC")
    .all() as { run_id: string }[];
  return rows.find((r) => !existsSync(join(nightshiftDir, "runs", r.run_id, "report.md")))?.run_id ?? null;
}

export async function runReport(
  ledger: Ledger,
  nightshiftDir: string,
  runId: string,
  deps: ReportDeps,
): Promise<{ path: string; discord: DiscordResult; dispatch: DispatchState }> {
  const facts = buildFacts(ledger, runId, deps.repo);
  const result = await writeSummary(
    ledger,
    { provider: deps.provider, modelId: deps.modelId, prices: deps.prices, runId },
    facts,
  );
  const report = renderReport(facts, result.summary);
  const dir = join(nightshiftDir, "runs", runId);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "report.md");
  writeFileSync(path, report);
  const discord = await postToDiscord(deps.webhookUrl, report, dir, deps.fetchFn);
  const dispatch = await sendDispatch(ledger, runId, report, deps);
  return { path, discord, dispatch };
}
