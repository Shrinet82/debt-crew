import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { benchRunId, LABEL_PATTERN, readBenchKind, REPAIR_KIND } from "../bench/bench.js";
import { buildCheckpoint, formatReport } from "../bench/report.js";
import { buildRepairReport, formatRepairReport } from "../bench/repair-report.js";
import { closeLedger, openLedger } from "../ledger/db.js";

function main(): number {
  const { values } = parseArgs({ options: { label: { type: "string" } } });
  const label = values.label ?? "";
  if (!LABEL_PATTERN.test(label)) {
    process.stderr.write("usage: bench:report --label <label>\n");
    return 2;
  }
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const nightshift = join(repoRoot, ".nightshift");
  const ledger = openLedger(join(nightshift, "ledger.sqlite"));
  try {
    const repair = readBenchKind(ledger, label) === REPAIR_KIND;
    const text = repair
      ? formatRepairReport(buildRepairReport(ledger, label))
      : formatReport(buildCheckpoint(ledger, label));
    const dir = join(nightshift, "runs", benchRunId(label));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, repair ? "repair-report.md" : "benchmark.md"), text);
    process.stdout.write(text);
    return 0;
  } finally {
    closeLedger(ledger);
  }
}

process.exitCode = main();
