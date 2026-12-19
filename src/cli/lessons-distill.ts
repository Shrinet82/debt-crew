import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig } from "../config.js";
import { createSonarClient } from "../clients/sonar.js";
import { closeLedger, openLedger } from "../ledger/db.js";
import { distillLessons, lessonsRunId } from "../memory/lessons.js";
import { createLessonAsk } from "../memory/lessons-model.js";
import { createAgentModel } from "../models.js";
import { dataDirOf } from "../night.js";

async function main(): Promise<number> {
  const { values } = parseArgs({ options: { config: { type: "string" } } });
  const config = loadConfig(resolve(values.config ?? "debt-crew.config.json"), process.env);
  const repoRoot = resolve(import.meta.dirname, "..", "..");
  const ledger = openLedger(resolve(dataDirOf(repoRoot, process.env), "ledger.sqlite"));
  try {
    const lines = await distillLessons(ledger, {
      ask: createLessonAsk(createAgentModel(config, process.env)),
      modelId: config.models.agent,
      prices: config.models.prices,
      runId: lessonsRunId(),
      ...(config.env.sonarToken ? { sonar: createSonarClient({ token: config.env.sonarToken }), projectKey: config.sonar.targetProjectKey } : {}),
    });
    for (const l of lines) process.stdout.write(`${l.id} ${l.ruleKey} ${l.reasonCode}: ${l.text}\n`);
    process.stdout.write(`distilled ${lines.length} lesson(s)\n`);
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
