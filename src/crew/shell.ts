import { execFile } from "node:child_process";
import { SH_BIN } from "../system-bins.js";

export interface ShellResult {
  exitCode: number;
  output: string;
}

export const OUTPUT_TAIL_CHARS = 3000;
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;

export function tail(text: string, max = OUTPUT_TAIL_CHARS): string {
  return text.length <= max ? text : text.slice(text.length - max);
}

export function runShell(
  command: string,
  cwd: string,
  env: Record<string, string>,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<ShellResult> {
  return new Promise((resolvePromise) => {
    execFile(
      SH_BIN,
      ["-c", command],
      { cwd, env, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const output = `${String(stdout)}${String(stderr)}`;
        const exitCode = err ? (typeof err.code === "number" ? err.code : 1) : 0;
        resolvePromise({ exitCode, output });
      },
    );
  });
}

export function checkEnv(execPath: string = process.execPath): Record<string, string> {
  const nodeDir = execPath.slice(0, Math.max(0, execPath.lastIndexOf("/")));
  return { PATH: `${nodeDir}:/usr/bin:/bin`, HOME: "/tmp" };
}
