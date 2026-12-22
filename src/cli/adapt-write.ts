import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { createWriterAsk, formatWriteResult, writeGuidance } from "../adapt/writer.js";
import { loadConfig } from "../config.js";
import { closeLedger, openLedger } from "../ledger/db.js";
import { createAgentModel } from "../models.js";
import { dataDirOf } from "../night.js";

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { config: { type: "string" }, "dry-run": { type: "boolean", default: false } },
  });
  const config = loadConfig(resolve(values.config ?? "debt-crew.config.json"), process.env);
  const repoRoot = resolve(import.meta.dirname, "..", "..");
  const ledger = openLedger(resolve(dataDirOf(repoRoot, process.env), "ledger.sqlite"));
  try {
    const result = await writeGuidance(ledger, {
      ask: createWriterAsk(createAgentModel(config, process.env)),
      modelId: config.models.agent,
      prices: config.models.prices,
      runId: `hint-${new Date().toISOString().replace(/\.\d+Z$/, "Z").replace(/[-:]/g, "")}`,
      dryRun: values["dry-run"],
    });
    process.stdout.write(formatWriteResult(result));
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
