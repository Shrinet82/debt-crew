import { configSchema, formatIssues } from "../config.js";
import {
  checkDisk,
  requiredPassed,
  runMachineChecks,
  printChecks,
  type CheckResult,
  type Exec,
  type MachineDeps,
} from "./checks.js";
import type { Output } from "./output.js";

export interface LastRun {
  runId: string;
  kind: string;
  startedUtc: string;
  endedUtc: string | null;
  exitCode: number | null;
}

export interface DoctorDeps extends MachineDeps {
  configPath: string;
  envPath: string;
  dashboardPort: number;
  readFile: (path: string) => Promise<string>;
  fetch: (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number }>;
  lastRun: () => Promise<LastRun | undefined>;
  liveValidate?: (ctx: LiveContext) => Promise<CheckResult[]>;
}

export interface LiveContext {
  configPath: string;
  envKeys: readonly string[];
}

export interface DoctorReport {
  ok: boolean;
  checks: CheckResult[];
}

export const REQUIRED_ENV_KEYS = ["GITHUB_TOKEN", "SONAR_TOKEN"] as const;
export const OPTIONAL_ENV_KEYS = ["DISCORD_WEBHOOK_URL"] as const;
export const AWS_KEY_SET = ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_REGION"] as const;

export const UNITS = [
  { unit: "debt-crew-night.timer", enabled: true, active: true },
  { unit: "debt-crew-report.timer", enabled: true, active: true },
  { unit: "debt-crew-dashboard.service", enabled: true, active: true },
] as const;

export function presentEnvKeys(text: string): string[] {
  const keys: string[] = [];
  for (const raw of text.split("\n")) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(raw);
    if (!m) continue;
    const value = (m[2] ?? "").trim().replace(/^(['"])(.*)\1$/, "$2");
    if (value.length > 0) keys.push(m[1] as string);
  }
  return keys;
}

export function checkEnvKeys(present: readonly string[]): CheckResult[] {
  const has = (k: string): boolean => present.includes(k);
  const results: CheckResult[] = [];
  for (const k of REQUIRED_ENV_KEYS) {
    results.push({
      id: `env:${k}`,
      label: k,
      status: has(k) ? "ok" : "fail",
      detail: has(k) ? "present" : "missing",
      hint: has(k) ? undefined : `add ${k}=... to .env, or run: npm run setup`,
      required: true,
    });
  }
  const profile = has("AWS_PROFILE");
  const keys = AWS_KEY_SET.every(has);
  const awsOk = profile || keys;
  const missingKeys = AWS_KEY_SET.filter((k) => !has(k));
  results.push({
    id: "env:aws",
    label: "AWS credentials",
    status: awsOk ? "ok" : "fail",
    detail: awsOk
      ? profile
        ? "AWS_PROFILE present"
        : "access key set present"
      : `missing AWS_PROFILE, or ${missingKeys.join(", ")}`,
    hint: awsOk ? undefined : "set AWS_PROFILE, or all of AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_REGION",
    required: true,
  });
  results.push({
    id: "env:AWS_REGION",
    label: "AWS_REGION",
    status: has("AWS_REGION") ? "ok" : "warn",
    detail: has("AWS_REGION") ? "present" : "not set",
    hint: has("AWS_REGION") ? undefined : "add AWS_REGION=... to .env, or run: npm run setup",
    required: false,
  });
  for (const k of OPTIONAL_ENV_KEYS) {
    results.push({
      id: `env:${k}`,
      label: `${k} (optional)`,
      status: has(k) ? "ok" : "warn",
      detail: has(k) ? "present" : "not set",
      hint: has(k) ? undefined : `optional; add ${k}=... to .env for Discord notices`,
      required: false,
    });
  }
  return results;
}

export async function checkConfig(deps: Pick<DoctorDeps, "readFile" | "configPath">): Promise<CheckResult> {
  const base = { id: "config", label: "config", required: true };
  let raw: unknown;
  try {
    raw = JSON.parse(await deps.readFile(deps.configPath));
  } catch {
    return {
      ...base,
      status: "fail",
      detail: `cannot read ${deps.configPath}`,
      hint: "run: npm run setup",
    };
  }
  const parsed = configSchema.safeParse(raw);
  if (parsed.success) return { ...base, status: "ok", detail: `${deps.configPath} is valid` };
  return {
    ...base,
    status: "fail",
    detail: formatIssues(parsed.error.issues).join("; "),
    hint: "fix the listed fields, or run: npm run setup",
  };
}

async function unitState(exec: Exec, verb: string, unit: string): Promise<string> {
  try {
    const r = await exec("systemctl", ["--user", verb, unit]);
    return r.stdout.trim() || (r.code === 0 ? "yes" : "no");
  } catch {
    return "unknown";
  }
}

export async function checkUnits(exec: Exec): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const { unit } of UNITS) {
    const enabled = await unitState(exec, "is-enabled", unit);
    const active = await unitState(exec, "is-active", unit);
    const ok = enabled === "enabled" && active === "active";
    results.push({
      id: `unit:${unit}`,
      label: unit,
      status: ok ? "ok" : "warn",
      detail: `${enabled}, ${active}`,
      hint: ok ? undefined : `systemctl --user enable --now ${unit}`,
      required: false,
    });
  }
  return results;
}

export async function checkDashboard(deps: Pick<DoctorDeps, "fetch" | "dashboardPort">): Promise<CheckResult> {
  const url = `http://127.0.0.1:${deps.dashboardPort}/`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 3000);
  try {
    const r = await deps.fetch(url, { signal: ctl.signal });
    return {
      id: "dashboard",
      label: "dashboard",
      status: r.ok ? "ok" : "warn",
      detail: `${url} answered ${r.status}`,
      hint: r.ok ? undefined : "check: systemctl --user status debt-crew-dashboard",
      required: false,
    };
  } catch {
    return {
      id: "dashboard",
      label: "dashboard",
      status: "warn",
      detail: `${url} not reachable`,
      hint: "start it: systemctl --user enable --now debt-crew-dashboard",
      required: false,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function checkLastRun(deps: Pick<DoctorDeps, "lastRun">): Promise<CheckResult> {
  const base = { id: "last-run", label: "last run", required: false };
  try {
    const run = await deps.lastRun();
    if (!run) return { ...base, status: "warn", detail: "no runs recorded yet" };
    const exit = run.exitCode === null ? "no exit recorded" : `exit ${run.exitCode}`;
    const bad = run.exitCode !== null && run.exitCode !== 0;
    return {
      ...base,
      status: bad ? "warn" : "ok",
      detail: `${run.runId} (${run.kind}) started ${run.startedUtc}, ${exit}`,
      hint: bad ? "see the run log under .nightshift/runs" : undefined,
    };
  } catch (e) {
    return {
      ...base,
      status: "warn",
      detail: `cannot read ledger: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

export async function runDoctor(deps: DoctorDeps): Promise<DoctorReport> {
  const machine = await runMachineChecks(deps);
  const checks: CheckResult[] = machine.filter((c) => c.id !== "disk");
  checks.push(await checkConfig(deps));
  let present: string[] = [];
  try {
    present = presentEnvKeys(await deps.readFile(deps.envPath));
  } catch {
    checks.push({
      id: "env",
      label: ".env",
      status: "fail",
      detail: `cannot read ${deps.envPath}`,
      hint: "run: npm run setup",
      required: true,
    });
  }
  checks.push(...checkEnvKeys(present));
  if (deps.liveValidate) checks.push(...(await deps.liveValidate({ configPath: deps.configPath, envKeys: present })));
  checks.push(...(await checkUnits(deps.exec)));
  checks.push(await checkDashboard(deps));
  checks.push(await checkLastRun(deps));
  checks.push(await checkDisk(deps.fs, deps.workDir));
  return { ok: requiredPassed(checks), checks };
}

export function printDoctor(out: Output, report: DoctorReport): void {
  out.header(1, 1, "Doctor");
  printChecks(out, report.checks);
  out.text(report.ok ? "\nAll required checks passed." : "\nSome required checks failed.");
}
