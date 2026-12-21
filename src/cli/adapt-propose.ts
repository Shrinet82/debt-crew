import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { proposeHint } from "../adapt/propose.js";
import { HINT_NAMES } from "../agents/hints.js";
import { closeLedger, openLedger } from "../ledger/db.js";

function main(): number {
  const { values } = parseArgs({ options: { kind: { type: "string" }, variant: { type: "string" } } });
  if (values.kind !== "prompt_hint" || values.variant === undefined || !HINT_NAMES.includes(values.variant)) {
    process.stderr.write("usage: adapt:propose --kind prompt_hint --variant <v2>\n");
    return 2;
  }
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const ledger = openLedger(join(repoRoot, ".nightshift", "ledger.sqlite"));
  try {
    const { adaptation, created } = proposeHint(ledger, values.variant);
    process.stdout.write(`prompt_hint ${values.variant}: ${adaptation.status}${created ? "" : " (already proposed)"}\n`);
    return 0;
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  } finally {
    closeLedger(ledger);
  }
}

process.exitCode = main();
