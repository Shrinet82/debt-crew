import { resolve } from "node:path";
import { runDashboardCli } from "../dashboard/cli.js";

runDashboardCli({
  argv: process.argv.slice(2),
  env: process.env,
  repoRoot: resolve(import.meta.dirname, "..", ".."),
  cwd: process.cwd(),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
}).then(
  (r) => {
    if ("exitCode" in r) {
      process.exitCode = r.exitCode;
      return;
    }
    const stop = (): void => void r.close();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  },
  (e: unknown) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
  },
);
