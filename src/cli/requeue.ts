import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { requeueRejected, type RequeuedItem } from "../crew/requeue.js";
import { closeLedger, openLedger } from "../ledger/db.js";

const HEAD = ["original", "rule", "file", "previous reason", "new id"];

export function formatRequeueTable(items: readonly RequeuedItem[]): string {
  const rows = [HEAD, ...items.map((i) => [i.from, i.ruleKey, i.file, i.previousReason ?? "-", i.to])];
  const widths = HEAD.map((_, c) => Math.max(...rows.map((r) => r[c]!.length)));
  return rows.map((r) => r.map((cell, c) => cell.padEnd(widths[c]!)).join("  ").trimEnd()).join("\n");
}

function main(): number {
  const { values } = parseArgs({
    options: { rejected: { type: "boolean" }, limit: { type: "string" }, "dry-run": { type: "boolean" } },
  });
  const limit = values.limit === undefined ? undefined : Number(values.limit);
  if (values.rejected !== true || (limit !== undefined && !(Number.isInteger(limit) && limit >= 1))) {
    process.stderr.write("usage: requeue --rejected [--limit <n>] [--dry-run]\n");
    return 2;
  }
  const dryRun = values["dry-run"] === true;
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const ledger = openLedger(join(repoRoot, ".nightshift", "ledger.sqlite"));
  try {
    const result = requeueRejected(ledger, { limit, dryRun });
    if (result.items.length === 0) {
      process.stdout.write("nothing to requeue\n");
      return 0;
    }
    process.stdout.write(`${formatRequeueTable(result.items)}\n`);
    process.stdout.write(dryRun ? `dry run: ${result.items.length} item(s) not queued\n` : `queued ${result.items.length} item(s) in ${result.runId}\n`);
    return 0;
  } finally {
    closeLedger(ledger);
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
