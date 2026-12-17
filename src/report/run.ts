import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";
import { writeSummary } from "../agents/reporter.js";
import type { Prices } from "../agents/dispatcher.js";
import type { Ledger } from "../ledger/db.js";
import { postToDiscord, type DiscordResult } from "./discord.js";
import { buildFacts } from "./facts.js";
import { renderReport } from "./template.js";

export interface ReportDeps {
  provider: ModelProvider;
  modelId: string;
  prices: Prices;
  repo: string;
  webhookUrl?: string;
  fetchFn?: typeof fetch;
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
): Promise<{ path: string; discord: DiscordResult }> {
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
  return { path, discord };
}
