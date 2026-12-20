import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runRepairReplay } from "../bench/repair-replay.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
runRepairReplay({ argv: process.argv.slice(2), env: process.env, repoRoot }).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
  },
);
