import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { formatAdaptationTable } from "../adapt/format.js";
import { closeLedger, listAdaptations, openLedger } from "../ledger/db.js";

function main(): number {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const ledger = openLedger(join(repoRoot, ".nightshift", "ledger.sqlite"));
  try {
    process.stdout.write(formatAdaptationTable(listAdaptations(ledger)));
    return 0;
  } finally {
    closeLedger(ledger);
  }
}

process.exitCode = main();
