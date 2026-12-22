import type { Output, Status } from "./output.js";

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface ExecOptions {
  env?: Record<string, string | undefined>;
  cwd?: string;
  timeoutMs?: number;
}

export type Exec = (command: string, args: string[], options?: ExecOptions) => Promise<ExecResult>;

export interface MachineFs {
  ensureWritable: (dir: string) => Promise<void>;
  freeBytes: (dir: string) => Promise<number>;
}

export interface MachineDeps {
  exec: Exec;
  fs: MachineFs;
  env: Record<string, string | undefined>;
  nodeVersion: string;
  minNode: string;
  workDir: string;
  tirionBin?: string;
  configTirionBin?: string;
  /** The target's install command, when known; pnpm and yarn must then be on PATH. */
  installCmd?: string;
}

export interface CheckResult {
  id: string;
  label: string;
  status: Status;
  detail: string;
  hint?: string;
  required: boolean;
}

export const MIN_FREE_BYTES = 2 * 1024 ** 3;

export function parseVersion(text: string): number[] {
  const m = /(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(text.replace(/^[^\d]*/, ""));
  if (!m) return [];
  return [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)];
}

export function versionAtLeast(actual: string, minimum: string): boolean {
  const a = parseVersion(actual);
  const b = parseVersion(minimum);
  if (a.length === 0) return false;
  for (let i = 0; i < 3; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

async function safeExec(exec: Exec, command: string, args: string[]): Promise<ExecResult> {
  try {
    return await exec(command, args);
  } catch (e) {
    return { code: -1, stdout: "", stderr: e instanceof Error ? e.message : String(e) };
  }
}

function firstLine(text: string): string {
  return text.split("\n")[0]?.trim() ?? "";
}

/** The bare version in an engines range such as ">=22.18". */
export function minVersionOf(range: string): string {
  return range.replace(/^[^\d]*/, "").trim();
}

export function checkNode(nodeVersion: string, minNode: string): CheckResult {
  const ok = versionAtLeast(nodeVersion, minNode);
  const min = minVersionOf(minNode);
  return {
    id: "node",
    label: "Node",
    status: ok ? "ok" : "fail",
    detail: ok ? nodeVersion : `${nodeVersion} (need ${min} or newer)`,
    hint: ok ? undefined : `install Node ${min} or newer (see .nvmrc)`,
    required: true,
  };
}

async function checkBinary(
  exec: Exec,
  spec: { id: string; label: string; command: string; args: string[]; required: boolean; hint: string },
): Promise<CheckResult> {
  const r = await safeExec(exec, spec.command, spec.args);
  const ok = r.code === 0;
  return {
    id: spec.id,
    label: spec.label,
    status: ok ? "ok" : spec.required ? "fail" : "warn",
    detail: ok ? firstLine(r.stdout) || "found" : "not found",
    hint: ok ? undefined : spec.hint,
    required: spec.required,
  };
}

export async function checkTirion(
  exec: Exec,
  tirionBin: string | undefined,
  configTirionBin?: string,
): Promise<CheckResult> {
  const candidates: { command: string; source: string }[] = [];
  if (tirionBin) {
    candidates.push({ command: tirionBin, source: "from --tirion-bin" });
  } else {
    if (configTirionBin) candidates.push({ command: configTirionBin, source: "from config" });
    candidates.push({ command: "tirion", source: "from PATH" });
  }
  for (const c of candidates) {
    const r = await safeExec(exec, c.command, ["--version"]);
    if (r.code !== 0) continue;
    const version = firstLine(r.stdout) || "found";
    const note = c.source === "from PATH" ? "" : ` (${c.source}: ${c.command})`;
    return { id: "tirion", label: "Tirion", status: "ok", detail: `${version}${note}`, required: true };
  }
  return {
    id: "tirion",
    label: "Tirion",
    status: "fail",
    detail: "not found",
    hint: "install Tirion and put it on PATH, or pass its path with --tirion-bin",
    required: true,
  };
}

/** The package manager an install command needs beyond the npm that comes with Node. */
export function packageManagerNeeded(installCmd: string): "pnpm" | "yarn" | undefined {
  const m = /^\s*(pnpm|yarn)(?:\s|$)/.exec(installCmd);
  return m?.[1] as "pnpm" | "yarn" | undefined;
}

export function checkPackageManager(exec: Exec, name: "pnpm" | "yarn"): Promise<CheckResult> {
  return checkBinary(exec, {
    id: name,
    label: name,
    command: "which",
    args: [name],
    required: true,
    hint: "sudo corepack enable",
  });
}

export async function checkSystemd(exec: Exec): Promise<CheckResult> {
  const r = await safeExec(exec, "systemctl", ["--user", "show-environment"]);
  const ok = r.code === 0;
  return {
    id: "systemd",
    label: "systemd user manager",
    status: ok ? "ok" : "warn",
    detail: ok ? "available" : "not available",
    hint: ok ? undefined : "without it the timers cannot be installed; run the night command by hand instead",
    required: false,
  };
}

export async function checkLinger(exec: Exec, env: Record<string, string | undefined>): Promise<CheckResult> {
  const user = env.USER ?? env.LOGNAME ?? "";
  const r = await safeExec(exec, "loginctl", ["show-user", user, "-p", "Linger"]);
  const on = r.code === 0 && /Linger=yes/.test(r.stdout);
  return {
    id: "linger",
    label: "linger",
    status: on ? "ok" : "warn",
    detail: on ? "enabled" : "off or unknown",
    hint: on ? undefined : `sudo loginctl enable-linger ${user || "$USER"}`,
    required: false,
  };
}

export async function checkWorkDir(fs: MachineFs, workDir: string): Promise<CheckResult> {
  try {
    await fs.ensureWritable(workDir);
    return { id: "workdir", label: "work dir", status: "ok", detail: `${workDir} is writable`, required: true };
  } catch (e) {
    return {
      id: "workdir",
      label: "work dir",
      status: "fail",
      detail: `${workDir} is not writable: ${e instanceof Error ? e.message : String(e)}`,
      hint: `create it and make it writable: mkdir -p ${workDir}`,
      required: true,
    };
  }
}

export async function checkDisk(fs: MachineFs, workDir: string): Promise<CheckResult> {
  let free: number;
  try {
    free = await fs.freeBytes(workDir);
  } catch (e) {
    return {
      id: "disk",
      label: "disk space",
      status: "warn",
      detail: `cannot read free space: ${e instanceof Error ? e.message : String(e)}`,
      required: false,
    };
  }
  const gb = (free / 1024 ** 3).toFixed(1);
  const ok = free >= MIN_FREE_BYTES;
  return {
    id: "disk",
    label: "disk space",
    status: ok ? "ok" : "warn",
    detail: `${gb} GB free`,
    hint: ok ? undefined : "free up at least 2 GB; clones and installs need room",
    required: false,
  };
}

export async function runMachineChecks(deps: MachineDeps): Promise<CheckResult[]> {
  const { exec } = deps;
  const manager = packageManagerNeeded(deps.installCmd ?? "");
  return [
    ...(manager ? [await checkPackageManager(exec, manager)] : []),
    checkNode(deps.nodeVersion, deps.minNode),
    await checkBinary(exec, {
      id: "git",
      label: "git",
      command: "git",
      args: ["--version"],
      required: true,
      hint: "install git with your package manager",
    }),
    await checkBinary(exec, {
      id: "gh",
      label: "gh (optional)",
      command: "gh",
      args: ["--version"],
      required: false,
      hint: "optional; install the GitHub CLI from https://cli.github.com",
    }),
    await checkTirion(exec, deps.tirionBin, deps.configTirionBin),
    await checkBinary(exec, {
      id: "bwrap",
      label: "bwrap",
      command: "bwrap",
      args: ["--version"],
      required: false,
      hint: "install bubblewrap (apt install bubblewrap) so the fixer can run sandboxed",
    }),
    await checkSystemd(exec),
    await checkLinger(exec, deps.env),
    await checkWorkDir(deps.fs, deps.workDir),
    await checkDisk(deps.fs, deps.workDir),
  ];
}

export function printChecks(out: Output, results: readonly CheckResult[]): void {
  for (const r of results) out.line(r.status, `${r.label}: ${r.detail}`, r.hint);
}

export function requiredPassed(results: readonly CheckResult[]): boolean {
  return results.every((r) => !r.required || r.status !== "fail");
}
