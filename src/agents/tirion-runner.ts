import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import {
  CommandSubagentRunner,
  createSandbox,
  createShellSubagentProfile,
} from "@future-agi/omega-core";
import type { FileConfig } from "../config.js";

export type TirionConfig = FileConfig["tirion"];

export interface TirionPaths {
  worktree: string;
  resultFile: string;
  promptFile: string;
}

export interface TirionResult {
  outcome?: { status?: string };
  exit_code?: number;
  exit_classification?: string;
  final_text?: string;
  usage?: unknown;
  [key: string]: unknown;
}

export interface TirionRun {
  exitCode: number | null;
  signal: string | null;
  elapsedMs: number;
  result: TirionResult | null;
}

export interface RunTirionOptions {
  tirion: TirionConfig;
  worktree: string;
  resultFile: string;
  promptFile: string;
  env?: Record<string, string | undefined>;
  extraEnv?: Record<string, string>;
  runner?: CommandSubagentRunner;
}

export function buildTirionArgs(tirion: TirionConfig, paths: TirionPaths): string[] {
  for (const name of ["worktree", "resultFile", "promptFile"] as const) {
    if (!isAbsolute(paths[name])) throw new Error(`${name} must be an absolute path: ${paths[name]}`);
  }
  const args = [
    "--cd",
    paths.worktree,
    "--access",
    "workspace",
    "--build-provider-profile",
    tirion.profile,
    "--build-base-model",
    tirion.model,
    "--prompt-permission-mode",
    "fail-on-ask",
  ];
  for (const t of tirion.allowTools) args.push("--allow-tool", t);
  for (const t of tirion.denyTools) args.push("--deny-tool", t);
  args.push(
    "--max-model-requests",
    "40",
    "--timeout",
    String(tirion.timeoutSeconds),
    "--reasoning-effort",
    tirion.reasoningEffort ?? "high",
    "--format",
    "result-json",
    "--result-file",
    paths.resultFile,
    "--prompt",
    `@${paths.promptFile}`,
  );
  return args;
}

export function tirionEnv(
  env: Record<string, string | undefined>,
  extraEnv: Record<string, string> = {},
): Record<string, string> {
  const out: Record<string, string> = {};
  if (env.HOME !== undefined) out.HOME = env.HOME;
  if (env.PATH !== undefined) out.PATH = env.PATH;
  return { ...out, ...extraEnv };
}

export function parseTirionResult(file: string): TirionResult | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as TirionResult;
  } catch {
    return null;
  }
}

export async function runTirion(opts: RunTirionOptions): Promise<TirionRun> {
  const args = buildTirionArgs(opts.tirion, {
    worktree: opts.worktree,
    resultFile: opts.resultFile,
    promptFile: opts.promptFile,
  });
  const profile = createShellSubagentProfile({
    id: "tirion",
    name: "tirion",
    runtime: "shell",
    command: opts.tirion.bin,
    args,
    cwd: opts.worktree,
    env: tirionEnv(opts.env ?? process.env, opts.extraEnv),
    timeoutMs: (opts.tirion.timeoutSeconds + 60) * 1000,
  });
  const sandbox = createSandbox({ mode: "local", root: opts.worktree, inheritEnv: false });
  const runner = opts.runner ?? new CommandSubagentRunner();
  const start = performance.now();
  const res = await runner.run({ task: "", profile, sandbox, cwd: opts.worktree });
  const elapsedMs = Math.round(performance.now() - start);
  let signal: string | null = null;
  if (res.timedOut) signal = "timeout";
  else if (res.cancelled) signal = "cancelled";
  return {
    exitCode: signal === null ? res.exitCode : null,
    signal,
    elapsedMs,
    result: parseTirionResult(opts.resultFile),
  };
}
