import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { decideAdaptation, formatDecision } from "../adapt/gate.js";
import { benchRunId, LABEL_PATTERN } from "../bench/bench.js";
import { closeLedger, openLedger, runHasExited, type AdaptationKind } from "../ledger/db.js";

const KINDS: readonly string[] = ["lessons", "repair", "prompt_hint"];

function main(): number {
  const { values } = parseArgs({ options: { kind: { type: "string" }, label: { type: "string" } } });
  const kind = values.kind ?? "";
  const label = values.label ?? "";
  if (!KINDS.includes(kind) || !LABEL_PATTERN.test(label)) {
    process.stderr.write("usage: adapt:gate --kind <lessons|repair|prompt_hint> --label <label>\n");
    return 2;
  }
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const ledger = openLedger(join(repoRoot, ".nightshift", "ledger.sqlite"));
  try {
    if (kind !== "prompt_hint" && !runHasExited(ledger, benchRunId(label))) {
      process.stderr.write(`label ${label} has no finished bench run\n`);
      return 1;
    }
    process.stdout.write(formatDecision(kind as AdaptationKind, label, decideAdaptation(ledger, kind as AdaptationKind, label)));
    return 0;
  } finally {
    closeLedger(ledger);
  }
}

process.exitCode = main();
