import type { FileConfig } from "../config.js";
import type { Exec } from "./checks.js";
import type { Output } from "./output.js";
import type { Prompter } from "./prompts.js";
import { redactAll, type EnvValues } from "./secrets.js";

export interface StepsFs {
  /** Newest modification time (ms) of any file under the directory, or undefined when it is missing or empty. */
  newestMtimeMs: (dir: string) => Promise<number | undefined>;
  /** Copies the unit files into the user unit directory and returns that directory. */
  installUnitFiles: () => Promise<string>;
}

export interface StepsDeps {
  exec: Exec;
  fs: StepsFs;
  /** The existing prepare path: clone, reset, install. Returns the base sha. */
  prepare: (config: FileConfig, token: string) => Promise<string>;
  /** Items with a closeout event in the dry run's ledger. */
  countHandled: (runId: string) => Promise<number>;
  platform: string;
  hostname: string;
  nodeBin: string;
  /** Where the units expect the repo to live (`~/debt-crew`). */
  expectedRoot: string;
}

export interface StepsContext {
  out: Output;
  prompter?: Prompter;
  env: Record<string, string | undefined>;
  repoRoot: string;
  configPath: string;
  config: FileConfig;
  values: EnvValues;
  skipDryRun: boolean;
  noSystemd: boolean;
  now: Date;
}

export const SYSTEMD_UNITS = [
  "debt-crew-night.timer",
  "debt-crew-report.timer",
  "debt-crew-dashboard.service",
] as const;

/** Enabled only when the config turns self-improvement on. */
export const IMPROVE_UNIT = "debt-crew-improve.timer";

export const DASHBOARD_PORT = 8787;
const IST_OFFSET_MS = 330 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const DRY_RUN_ITEMS = 3;
const DRY_RUN_TIMEOUT_MS = 180_000;
const BUILD_TIMEOUT_MS = 300_000;
const PREPARE_TIMEOUT_NOTE = "clone and install can take a few minutes";

/** The next time the night window opens, as a Date. */
export function nextWindowStart(now: Date, start: string): Date {
  const m = /^(\d{2}):(\d{2})$/.exec(start);
  const minutes = m ? Number(m[1]) * 60 + Number(m[2]) : 23 * 60 + 30;
  const dayStart = Math.floor((now.getTime() + IST_OFFSET_MS) / DAY_MS) * DAY_MS - IST_OFFSET_MS;
  let at = dayStart + minutes * 60_000;
  if (at <= now.getTime()) at += DAY_MS;
  return new Date(at);
}

export function formatIst(date: Date): string {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS).toISOString();
  return `${shifted.slice(0, 10)} ${shifted.slice(11, 16)} IST`;
}

export function dryRunId(now: Date): string {
  return `demo-setup-dryrun-${now.toISOString().replace(/\D/g, "").slice(0, 14)}`;
}

export function needsBuild(distMtime: number | undefined, srcMtime: number | undefined): boolean {
  if (distMtime === undefined) return true;
  return srcMtime !== undefined && srcMtime > distMtime;
}

export function summaryBox(lines: readonly string[]): string {
  const width = Math.max(...lines.map((l) => [...l].length));
  const bar = `+${"-".repeat(width + 2)}+`;
  const body = lines.map((l) => `| ${l}${" ".repeat(width - [...l].length)} |`);
  return [bar, ...body, bar].join("\n");
}

export function finishLines(host: string, nextStart: Date): string[] {
  return [
    "Setup is done.",
    "",
    `Next night window starts: ${formatIst(nextStart)}`,
    "",
    "Open the dashboard from your own machine:",
    `  ssh -L ${DASHBOARD_PORT}:localhost:${DASHBOARD_PORT} ${host}`,
    `  then visit http://localhost:${DASHBOARD_PORT}`,
    "",
    "Check everything again at any time:",
    "  npm run doctor",
  ];
}

function tail(text: string, values: EnvValues): string {
  const lines = redactAll(text, values).trim().split("\n");
  return lines.slice(-3).join(" | ").slice(0, 300);
}

async function runStep(
  exec: Exec,
  command: string,
  args: string[],
  options: { cwd?: string; timeoutMs?: number; env?: Record<string, string | undefined> },
): Promise<{ ok: boolean; output: string }> {
  try {
    const r = await exec(command, args, options);
    return { ok: r.code === 0, output: `${r.stdout}\n${r.stderr}` };
  } catch (e) {
    return { ok: false, output: e instanceof Error ? e.message : String(e) };
  }
}

/** Step 5: build the crew when needed, then clone and install the target. */
export async function prepareStep(deps: StepsDeps, ctx: StepsContext): Promise<boolean> {
  const { out } = ctx;
  out.header(5, 8, "Prepare");
  const dist = await deps.fs.newestMtimeMs(`${ctx.repoRoot}/dist`);
  const src = await deps.fs.newestMtimeMs(`${ctx.repoRoot}/src`);
  if (needsBuild(dist, src)) {
    out.checking("building the crew");
    const built = await runStep(deps.exec, "npm", ["run", "build"], { cwd: ctx.repoRoot, timeoutMs: BUILD_TIMEOUT_MS });
    if (!built.ok) {
      out.line("fail", `build failed: ${tail(built.output, ctx.values)}`, "run: npm run build, and fix what it reports");
      return false;
    }
    out.line("ok", "crew built");
  } else {
    out.line("ok", "crew build is up to date");
  }
  out.checking(PREPARE_TIMEOUT_NOTE);
  try {
    const sha = await deps.prepare(ctx.config, ctx.values.GITHUB_TOKEN ?? "");
    out.line("ok", `${ctx.config.target.repo} cloned and installed at ${sha.slice(0, 7)}`);
    return true;
  } catch (e) {
    const message = redactAll(e instanceof Error ? e.message : String(e), ctx.values).slice(0, 300);
    out.line("fail", `prepare failed: ${message}`, "check the token, the repo name and the install command, then run setup again");
    return false;
  }
}

/** Step 6: a short fake run under its own run id. */
export async function dryRunStep(deps: StepsDeps, ctx: StepsContext): Promise<boolean> {
  const { out } = ctx;
  out.header(6, 8, "Dry run");
  if (ctx.skipDryRun) {
    out.line("warn", "dry run skipped (--skip-dry-run)");
    return true;
  }
  const runId = dryRunId(ctx.now);
  out.checking("running a short fake run");
  const r = await runStep(
    deps.exec,
    deps.nodeBin,
    ["dist/night.js", "--config", ctx.configPath, "--run-id", runId, "--max-items", String(DRY_RUN_ITEMS)],
    { cwd: ctx.repoRoot, timeoutMs: DRY_RUN_TIMEOUT_MS, env: { ...ctx.env, ...ctx.values, DEBT_CREW_FAKES: "1" } },
  );
  if (!r.ok) {
    out.line("fail", `dry run failed: ${tail(r.output, ctx.values)}`, `see .nightshift/demo/runs/${runId}`);
    return false;
  }
  let handled = 0;
  try {
    handled = await deps.countHandled(runId);
  } catch {
    // the run itself succeeded; the count is only a report
  }
  out.line("ok", `dry run ok: ${handled} items handled`);
  return true;
}

/** Step 7: install and enable the user units. Never fails setup. */
export async function systemdStep(deps: StepsDeps, ctx: StepsContext): Promise<void> {
  const { out } = ctx;
  out.header(7, 8, "systemd");
  if (ctx.noSystemd) {
    out.line("warn", "systemd skipped (--no-systemd)");
    return;
  }
  const manager = await runStep(deps.exec, "systemctl", ["--user", "show-environment"], {});
  const available = deps.platform === "linux" && manager.ok;
  if (!available) {
    out.line("warn", "no systemd user manager here, units not installed", "run the night command by hand, or see docs/setup-systemd.md");
    return;
  }
  const install = ctx.prompter ? await ctx.prompter.confirm("Install and enable the systemd units?", true) : true;
  if (!install) {
    out.line("warn", "units not installed", "see docs/setup-systemd.md to do it later");
    return;
  }
  if (ctx.repoRoot !== deps.expectedRoot) {
    out.line("warn", `the units expect the repo at ${deps.expectedRoot}, it is at ${ctx.repoRoot}`, "move or link the repo there before the first night");
  }
  try {
    const dest = await deps.fs.installUnitFiles();
    out.line("ok", `unit files copied to ${dest}`);
  } catch (e) {
    out.line("fail", `cannot copy the unit files: ${e instanceof Error ? e.message : String(e)}`, "see docs/setup-systemd.md");
    return;
  }
  const reload = await runStep(deps.exec, "systemctl", ["--user", "daemon-reload"], {});
  if (!reload.ok) {
    out.line("fail", `daemon-reload failed: ${tail(reload.output, ctx.values)}`, "run: systemctl --user daemon-reload");
    return;
  }
  const units = ctx.config.improve?.enabled === true ? [...SYSTEMD_UNITS, IMPROVE_UNIT] : SYSTEMD_UNITS;
  for (const unit of units) {
    const r = await runStep(deps.exec, "systemctl", ["--user", "enable", "--now", unit], {});
    if (r.ok) out.line("ok", `${unit} enabled`);
    else out.line("fail", `${unit} not enabled: ${tail(r.output, ctx.values)}`, `run: systemctl --user enable --now ${unit}`);
  }
  const user = ctx.env.USER ?? ctx.env.LOGNAME ?? "";
  const linger = await runStep(deps.exec, "loginctl", ["show-user", user, "-p", "Linger"], {});
  if (!(linger.ok && /Linger=yes/.test(linger.output))) {
    out.line("warn", "linger is off, so the timers stop when you log out", `sudo loginctl enable-linger ${user || "$USER"}`);
  }
}

/** Step 8: the summary box. */
export function finishStep(deps: StepsDeps, ctx: StepsContext): void {
  ctx.out.header(8, 8, "Finish");
  const next = nextWindowStart(ctx.now, ctx.config.window.start);
  ctx.out.text(summaryBox(finishLines(deps.hostname, next)));
}

/** Steps 5 to 8. Returns the process exit code. */
export async function runSteps(deps: StepsDeps, ctx: StepsContext): Promise<number> {
  if (!(await prepareStep(deps, ctx))) return 1;
  if (!(await dryRunStep(deps, ctx))) return 1;
  await systemdStep(deps, ctx);
  finishStep(deps, ctx);
  return 0;
}
