import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { closeLedger, openLedger } from "../ledger/db.js";
import { lessonsRunId, retireLessons } from "../memory/lessons.js";
import { dataDirOf } from "../night.js";

function main(): number {
  const { values, positionals } = parseArgs({ options: { note: { type: "string" } }, allowPositionals: true });
  if (positionals.length === 0 || !values.note?.trim()) {
    process.stderr.write("usage: lessons:retire <id...> --note <text>\n");
    return 2;
  }
  const repoRoot = resolve(import.meta.dirname, "..", "..");
  const ledger = openLedger(resolve(dataDirOf(repoRoot, process.env), "ledger.sqlite"));
  try {
    const missing = retireLessons(ledger, positionals, values.note.trim(), lessonsRunId());
    process.stdout.write(`retired ${positionals.length - missing.length} lesson(s)\n`);
    for (const id of missing) process.stderr.write(`no such lesson: ${id}\n`);
    return missing.length > 0 ? 1 : 0;
  } finally {
    closeLedger(ledger);
  }
}

process.exitCode = main();
