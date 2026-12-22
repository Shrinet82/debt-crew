import { resolve } from "node:path";
import { runImprove } from "../adapt/improve.js";

const repoRoot = resolve(import.meta.dirname, "..", "..");
runImprove({ argv: process.argv.slice(2), env: process.env, repoRoot }).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
  },
);
