import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig } from "../config.js";
import { closeLedger, openLedger } from "../ledger/db.js";
import { createAgentModel } from "../models.js";
import { dataDirOf } from "../night.js";
import { latestUnreportedRun, resendReport, runReport } from "../report/run.js";

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      config: { type: "string" },
      "run-id": { type: "string" },
      run: { type: "string" },
      "dispatch-only": { type: "boolean", default: false },
      force: { type: "boolean", default: false },
    },
  });
  if (!values.config) {
    process.stderr.write("usage: report --config <file> [--run-id <id>] [--dispatch-only --run <id> [--force]]\n");
    return 2;
  }
  const config = loadConfig(values.config, process.env);
  const repoRoot = resolve(import.meta.dirname, "..", "..");
  const dataDir = dataDirOf(repoRoot, process.env);
  const ledger = openLedger(resolve(dataDir, "ledger.sqlite"));
  try {
    const notify = config.notify?.githubIssue
      ? { repo: config.notify.githubIssue.repo, token: config.env.githubToken }
      : undefined;
    if (values["dispatch-only"]) {
      const id = values.run ?? values["run-id"];
      if (!id) {
        process.stderr.write("--dispatch-only needs --run <id>\n");
        return 2;
      }
      const state = await resendReport(ledger, dataDir, id, notify, values.force);
      process.stdout.write(`dispatch: ${state}\n`);
      return state === "failed" || state === "missing" ? 1 : 0;
    }
    const runId = values["run-id"] ?? values.run ?? latestUnreportedRun(ledger, dataDir);
    if (runId === null) {
      process.stdout.write("no run needs a report\n");
      return 0;
    }
    const { path, discord, dispatch } = await runReport(ledger, dataDir, runId, {
      provider: createAgentModel(config, process.env),
      modelId: config.models.agent,
      prices: config.models.prices,
      repo: config.target.repo,
      webhookUrl: config.env.discordWebhookUrl,
      notify,
    });
    process.stdout.write(`report written to ${path}; discord: ${discord}; dispatch: ${dispatch}\n`);
    return 0;
  } finally {
    closeLedger(ledger);
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
  },
);
