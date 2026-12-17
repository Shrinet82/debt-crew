import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCheckpoint, formatSummary, listBenchLabels } from "../bench/report.js";
import { closeLedger, openLedger } from "../ledger/db.js";

function main(): number {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const nightshift = join(repoRoot, ".nightshift");
  const ledger = openLedger(join(nightshift, "ledger.sqlite"));
  try {
    const text = formatSummary(listBenchLabels(ledger).map((label) => buildCheckpoint(ledger, label)));
    mkdirSync(join(nightshift, "runs"), { recursive: true });
    writeFileSync(join(nightshift, "runs", "benchmark-summary.md"), text);
    process.stdout.write(text);
    return 0;
  } finally {
    closeLedger(ledger);
  }
}

process.exitCode = main();
