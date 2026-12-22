import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createGithubClient } from "../clients/github.js";
import { createSonarClient } from "../clients/sonar.js";
import { ConfigError, EXIT_CONFIG, loadConfig, type Config } from "../config.js";
import type { CrewEnv } from "../crew/env.js";
import { windowFor, type RunWindow } from "../crew/window.js";
import { closeLedger, createRun, openLedger, recordEvent, runHasExited, type Ledger } from "../ledger/db.js";
import { formatRedactedLine } from "../log-line.js";
import { dataDirOf, type NightOptions } from "../night.js";
import { exportRun } from "../runlog.js";

export interface BenchRunArgs {
  runId: string;
  label: string;
  /** The `--config` flag. */
  config: string | undefined;
  /** The `--until` flag. */
  until: string | undefined;
  /** The run may be started again after it exited cleanly. */
  resumable?: boolean;
}

export interface BenchRunHooks {
  /** A message to refuse the run with before config is loaded, or null to go on. */
  refuse: (ledger: Ledger) => string | null;
  /** The command's own config tweaks. */
  configure: (loaded: Config) => Config;
}

export interface BenchRun {
  ledger: Ledger;
  crew: CrewEnv;
  window: RunWindow;
  now: () => Date;
  /** Records `process_exited`, exports the run, closes the ledger and returns the code. */
  exit: (code: number) => number;
}

/**
 * Opens the ledger, loads the config and starts a bench run: `createRun` and `process_started`.
 * Returns an exit code instead when the run is refused or the config is invalid.
 */
export function startBenchRun(
  options: NightOptions,
  args: BenchRunArgs,
  hooks: BenchRunHooks,
  out: (t: string) => void,
): BenchRun | number {
  const { runId, label } = args;
  const nowMs = options.crew?.nowMs ?? Date.now;
  const now = (): Date => new Date(nowMs());
  const dataDir = dataDirOf(options.repoRoot, options.env);
  mkdirSync(dataDir, { recursive: true });
  const secrets: string[] = [];
  const ledger = openLedger(join(dataDir, "ledger.sqlite"), {
    now: () => new Date(nowMs()).toISOString(),
    onEvent: (e) => console.log(formatRedactedLine(e, secrets)),
  });
  const spent = args.resumable !== true && runHasExited(ledger, runId);
  const refusal = spent ? `label ${label} already has a run\n` : hooks.refuse(ledger);
  if (refusal !== null) {
    out(refusal);
    closeLedger(ledger);
    return EXIT_CONFIG;
  }

  const exit = (code: number): number => {
    recordEvent(ledger, { runId, type: "process_exited", detail: { code } });
    try {
      exportRun(ledger, runId, join(dataDir, "runs", runId), secrets);
    } catch (e) {
      out(`run export failed: ${e instanceof Error ? e.message : String(e)}\n`);
    }
    closeLedger(ledger);
    return code;
  };

  let crew: CrewEnv;
  let window: RunWindow;
  try {
    const config = hooks.configure(loadConfig(resolve(args.config ?? "debt-crew.config.json"), options.env));
    window = windowFor("test", now(), {
      start: config.window.start,
      drainBy: config.window.drainBy,
      timeoutSeconds: config.tirion.timeoutSeconds,
      sonarTimeoutMinutes: config.sonar.timeoutMinutes,
      until: args.until,
    });
    secrets.push(config.env.githubToken, config.env.sonarToken);
    crew = {
      config,
      repoRoot: options.repoRoot,
      dataDir,
      workDir: config.workDir,
      window: { drainBy: window.drainBy, attemptCutoff: window.attemptCutoff },
      github:
        options.clients?.github ?? createGithubClient({ token: config.env.githubToken, repo: config.target.repo }),
      sonar: options.clients?.sonar ?? createSonarClient({ token: config.env.sonarToken }),
      ...options.crew,
    };
  } catch (e) {
    if (e instanceof ConfigError || (e instanceof Error && /^(--until|invalid time)/.test(e.message))) {
      out(`${e.message}\n`);
      return exit(EXIT_CONFIG);
    }
    closeLedger(ledger);
    throw e;
  }

  createRun(ledger, runId, "test");
  recordEvent(ledger, { runId, type: "process_started", detail: { pid: process.pid, bench: label } });
  return { ledger, crew, window, now, exit };
}
