import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { benchRunId, LABEL_PATTERN } from "../bench/bench.js";
import { closeLedger, openLedger, runHasExited } from "../ledger/db.js";
import { formatGate, runLessonGate } from "../memory/gate.js";

function main(): number {
  const { values } = parseArgs({ options: { label: { type: "string" } } });
  const label = values.label ?? "";
  if (!LABEL_PATTERN.test(label)) {
    process.stderr.write("usage: lessons:gate --label <label>\n");
    return 2;
  }
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const ledger = openLedger(join(repoRoot, ".nightshift", "ledger.sqlite"));
  try {
    if (!runHasExited(ledger, benchRunId(label))) {
      process.stderr.write(`label ${label} has no finished bench run\n`);
      return 1;
    }
    process.stdout.write(formatGate(runLessonGate(ledger, label)));
    return 0;
  } finally {
    closeLedger(ledger);
  }
}

process.exitCode = main();
