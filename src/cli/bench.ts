import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runBench } from "../bench/bench.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
runBench({ argv: process.argv.slice(2), env: process.env, repoRoot }).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
  },
);
