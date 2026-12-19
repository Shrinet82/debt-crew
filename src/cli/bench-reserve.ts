import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { reserveBenchmark, reserveFromRejected, SET_PATTERN } from "../bench/bench.js";
import { closeLedger, MAIN_SET, openLedger } from "../ledger/db.js";

function main(): number {
  const { values } = parseArgs({
    options: {
      count: { type: "string" },
      rule: { type: "string" },
      set: { type: "string" },
      "from-rejected": { type: "boolean" },
    },
  });
  const setName = values.set ?? MAIN_SET;
  const fromRejected = values["from-rejected"] === true;
  const count = values.count === undefined ? undefined : Number(values.count);
  const countOk = count === undefined || (Number.isInteger(count) && count >= 1);
  const usage = (): number => {
    process.stderr.write(
      "usage: bench:reserve --count <n> --rule <rule key>\n       bench:reserve --set <name> --from-rejected [--count <n>]\n",
    );
    return 2;
  };
  if (!SET_PATTERN.test(setName) || !countOk) return usage();
  if (setName === MAIN_SET ? count === undefined || !values.rule || fromRejected : !fromRejected) return usage();
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const ledger = openLedger(join(repoRoot, ".nightshift", "ledger.sqlite"));
  try {
    const result =
      setName === MAIN_SET
        ? reserveBenchmark(ledger, values.rule!, count!)
        : reserveFromRejected(ledger, setName, count);
    process.stdout.write(
      `${result.created ? "reserved" : "already reserved"} ${result.ids.length} item(s)\n${result.ids.join("\n")}\n`,
    );
    return result.created ? 0 : 1;
  } finally {
    closeLedger(ledger);
  }
}

process.exitCode = main();
