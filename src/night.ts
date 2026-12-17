import { execFile } from "node:child_process";
import { PS_BIN } from "./system-bins.js";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createGithubClient } from "./clients/github.js";
import { createSonarClient } from "./clients/sonar.js";
import { ConfigError, EXIT_CONFIG, loadConfig, type Config, type Env } from "./config.js";
import { ATTEMPT_STEPS, runAttempt, type AttemptStepName } from "./crew/attempt.js";
import { closeout } from "./crew/closeout.js";
import type { CrewEnv, GithubApi, SonarApi } from "./crew/env.js";
import { prepare } from "./crew/prepare.js";
import { parseTirionPids } from "./crew/pure.js";
import { createRealDeps } from "./crew/steps.js";
import {
  closedItemIds,
  closeLedger,
  createRun,
  insertItem,
  interruptRunning,
  listItemIds,
  nextItem,
  openLedger,
  recordEvent,
  type Ledger,
  type RunKind,
} from "./ledger/db.js";
import { formatRedactedLine } from "./log-line.js";
import { planItems } from "./scouts/debt.js";

export interface NightOptions {
  argv: string[];
  env: Env;
  repoRoot: string;
  clients?: { github: GithubApi; sonar: SonarApi };
  crew?: Partial<CrewEnv>;
  listProcesses?: () => Promise<string>;
  killProcess?: (pid: number) => void;
  out?: (text: string) => void;
}

export function runKindOf(runId: string): RunKind {
  for (const kind of ["chaos", "test", "demo"] as const) {
    if (runId.startsWith(`${kind}-`)) return kind;
  }
  return "night";
}

export function defaultRunId(date = new Date()): string {
  return `night-${date.toISOString().slice(0, 10).replaceAll("-", "")}`;
}

export function stepNumber(step: string): number | null {
  const i = ATTEMPT_STEPS.indexOf(step as AttemptStepName);
  return i < 0 ? null : i + 1;
}

function listProcessesDefault(): Promise<string> {
  return new Promise((resolvePromise) => {
    execFile(PS_BIN, ["-eo", "pid,args"], { maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      resolvePromise(err ? "" : String(stdout));
    });
  });
}

function killDefault(pid: number): void {
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, "SIGKILL");
      return;
    } catch {
      continue;
    }
  }
}

export async function startupRepair(
  ledger: Ledger,
  runId: string,
  kind: RunKind,
  workDir: string,
  listProcesses: () => Promise<string>,
  kill: (pid: number) => void,
): Promise<void> {
  const interrupted = interruptRunning(ledger, kind);
  for (const pid of parseTirionPids(await listProcesses(), workDir)) kill(pid);
  for (const row of interrupted) {
    const n = stepNumber(row.step);
    if (n === null) continue;
    recordEvent(ledger, {
      runId,
      type: "resumed",
      itemId: row.itemId,
      attempt: row.attempt,
      step: row.step,
      detail: `picked up again at step ${n} of ${ATTEMPT_STEPS.length}`,
    });
  }
}

function dataDirOf(repoRoot: string, env: Env): string {
  const base = join(repoRoot, ".nightshift");
  return env.DEBT_CREW_FAKES === "1" ? join(base, "demo") : base;
}

export async function runNight(options: NightOptions): Promise<number> {
  const out = options.out ?? ((t: string) => process.stdout.write(t));
  const { values } = parseArgs({
    args: options.argv,
    options: {
      config: { type: "string" },
      "run-id": { type: "string" },
      "max-items": { type: "string" },
    },
  });
  const runId = values["run-id"] ?? defaultRunId();
  const kind = runKindOf(runId);
  const dataDir = dataDirOf(options.repoRoot, options.env);
  mkdirSync(dataDir, { recursive: true });
  const secrets: string[] = [];
  const ledger = openLedger(join(dataDir, "ledger.sqlite"), {
    onEvent: (e) => console.log(formatRedactedLine(e, secrets)),
  });

  const exit = (code: number): number => {
    recordEvent(ledger, { runId, type: "process_exited", detail: { code } });
    closeLedger(ledger);
    return code;
  };

  let config: Config;
  try {
    config = loadConfig(resolve(values.config ?? "debt-crew.config.json"), options.env);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    out(`${e.message}\n`);
    return exit(EXIT_CONFIG);
  }

  secrets.push(config.env.githubToken, config.env.sonarToken);
  createRun(ledger, runId, kind);
  recordEvent(ledger, { runId, type: "process_started", detail: { pid: process.pid } });
  try {
    const maxItems = values["max-items"] === undefined ? config.tirion.runsPerNight : Number(values["max-items"]);
    if (!Number.isInteger(maxItems) || maxItems < 0) throw new Error("--max-items must be a non-negative integer");

    const crew: CrewEnv = {
      config,
      repoRoot: options.repoRoot,
      dataDir,
      workDir: config.workDir,
      github:
        options.clients?.github ??
        createGithubClient({ token: config.env.githubToken, repo: config.target.repo }),
      sonar: options.clients?.sonar ?? createSonarClient({ token: config.env.sonarToken }),
      ...options.crew,
    };

    await startupRepair(
      ledger,
      runId,
      kind,
      config.workDir,
      options.listProcesses ?? listProcessesDefault,
      options.killProcess ?? killDefault,
    );
    const baseSha = await prepare(ledger, crew, runId);

    const issues = await crew.sonar.searchIssues({
      projectKey: config.sonar.targetProjectKey,
      types: config.filters.types,
      severities: config.filters.severities,
    });
    const planned = planItems(issues, {
      types: config.filters.types,
      severities: config.filters.severities,
      excludeGlobs: config.filters.excludeGlobs,
      maxIssuesPerItem: config.limits.maxIssuesPerItem,
      knownItemIds: listItemIds(ledger),
      pausedRules: [],
    });
    for (const item of planned) {
      insertItem(ledger, {
        id: item.id,
        runId,
        ruleKey: item.rule,
        file: item.file,
        issueKeys: item.issues.map((i) => i.key),
        baseSha,
      });
    }

    const deps = createRealDeps(crew);
    const closed = new Set(closedItemIds(ledger, runId));
    while (closed.size < maxItems) {
      const item = nextItem(ledger);
      if (!item) break;
      await runAttempt(ledger, deps, { itemId: item.id, attempt: 1 });
      await closeout(ledger, crew, item.id);
      closed.add(item.id);
    }
    return exit(0);
  } catch (e) {
    out(`${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
    return exit(1);
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  runNight({ argv: process.argv.slice(2), env: process.env, repoRoot }).then(
    (code) => {
      process.exitCode = code;
    },
    (e: unknown) => {
      process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
      process.exitCode = 1;
    },
  );
}
