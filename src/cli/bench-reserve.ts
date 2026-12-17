import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { reserveBenchmark } from "../bench/bench.js";
import { closeLedger, openLedger } from "../ledger/db.js";

function main(): number {
  const { values } = parseArgs({ options: { count: { type: "string" }, rule: { type: "string" } } });
  const count = Number(values.count);
  if (!Number.isInteger(count) || count < 1 || !values.rule) {
    process.stderr.write("usage: bench:reserve --count <n> --rule <rule key>\n");
    return 2;
  }
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const ledger = openLedger(join(repoRoot, ".nightshift", "ledger.sqlite"));
  try {
    const result = reserveBenchmark(ledger, values.rule, count);
    process.stdout.write(
      `${result.created ? "reserved" : "already reserved"} ${result.ids.length} item(s)\n${result.ids.join("\n")}\n`,
    );
    return result.created ? 0 : 1;
  } finally {
    closeLedger(ledger);
  }
}

process.exitCode = main();
