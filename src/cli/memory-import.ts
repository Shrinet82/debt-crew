import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createGithubClient } from "../clients/github.js";
import { loadConfig } from "../config.js";
import { closeLedger, openLedger } from "../ledger/db.js";
import { importHumanDecisions } from "../memory/decisions.js";
import { defaultRunId } from "../night.js";

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { config: { type: "string" }, "run-id": { type: "string" } },
  });
  const config = loadConfig(resolve(values.config ?? "debt-crew.config.json"), process.env);
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const ledger = openLedger(join(repoRoot, ".nightshift", "ledger.sqlite"));
  try {
    const github = createGithubClient({ token: config.env.githubToken, repo: config.target.repo });
    const count = await importHumanDecisions(ledger, github, values["run-id"] ?? defaultRunId());
    process.stdout.write(`imported ${count} decision(s)\n`);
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
