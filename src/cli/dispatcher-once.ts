import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { planQueue } from "../agents/dispatcher.js";
import { loadConfig } from "../config.js";
import { closeLedger, openLedger } from "../ledger/db.js";
import { createAgentModel } from "../models.js";
import { checkPausedRules } from "../memory/pause.js";
import { dataDirOf } from "../night.js";
import { targetDir } from "../crew/env.js";

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { config: { type: "string" }, store: { type: "boolean", default: false } },
  });
  if (!values.config) {
    process.stderr.write("usage: dispatcher-once --config <file> [--store]\n");
    return 2;
  }
  const config = loadConfig(values.config, process.env);
  const repoRoot = resolve(import.meta.dirname, "..", "..");
  const dataDir = dataDirOf(repoRoot, process.env);
  const ledger = openLedger(resolve(dataDir, "ledger.sqlite"));
  try {
    const runId = "dispatcher-once";
    const paused = checkPausedRules(ledger, runId, new Date()).map((p) => p.ruleKey);
    const result = await planQueue(
      ledger,
      {
        provider: createAgentModel(config, process.env),
        modelId: config.models.agent,
        prices: config.models.prices,
        runId: null,
        targetDir: targetDir({ workDir: config.workDir } as Parameters<typeof targetDir>[0]),
      },
      paused,
      { store: values.store },
    );
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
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
