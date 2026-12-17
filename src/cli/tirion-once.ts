import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { loadConfig } from "../config.js";
import { runTirion } from "../agents/tirion-runner.js";

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      config: { type: "string" },
      worktree: { type: "string" },
      prompt: { type: "string" },
      result: { type: "string" },
    },
  });
  const { config, worktree, prompt, result } = values;
  if (!config || !worktree || !prompt || !result) {
    process.stderr.write("usage: tirion-once --config <file> --worktree <dir> --prompt <file> --result <file>\n");
    return 2;
  }
  const cfg = loadConfig(config, process.env);
  const run = await runTirion({
    tirion: cfg.tirion,
    worktree: resolve(worktree),
    promptFile: resolve(prompt),
    resultFile: resolve(result),
    env: process.env,
  });
  process.stdout.write(
    `${JSON.stringify({
      exitCode: run.exitCode,
      signal: run.signal,
      elapsedMs: run.elapsedMs,
      status: run.result?.outcome?.status ?? null,
      classification: run.result?.exit_classification ?? null,
    })}\n`,
  );
  return run.exitCode ?? 1;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
  },
);
