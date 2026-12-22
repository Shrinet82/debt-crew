import { execFile } from "node:child_process";
import { effectiveHint, effectiveRepairRounds } from "./adapt/effective.js";
import { PS_BIN } from "./system-bins.js";
import { planQueue } from "./agents/dispatcher.js";
import { createAgentModel } from "./models.js";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createGithubClient } from "./clients/github.js";
import { createSonarClient } from "./clients/sonar.js";
import { ConfigError, EXIT_CONFIG, loadConfig, type Config, type Env } from "./config.js";
import { ATTEMPT_STEPS, isNotOk, type AttemptStepName } from "./crew/attempt.js";
import { runItemAttempts } from "./crew/repair.js";
import { closeout } from "./crew/closeout.js";
import { defaultSleep, targetDir, type CrewEnv, type GithubApi, type SonarApi } from "./crew/env.js";
import { prepare } from "./crew/prepare.js";
import { HEARTBEAT_MS, startHeartbeat, type HeartbeatTimers } from "./crew/heartbeat.js";
import { firstLine, parseTirionPids } from "./crew/pure.js";
import { createRealDeps } from "./crew/steps.js";
import { canStartAttempt, runDateOf, windowFor, type RunWindow } from "./crew/window.js";
import {
  closedInRun,
  hasRankedQueued,
  closeLedger,
  countQueued,
  createRun,
  fixerAvailable,
  insertItem,
  interruptRunning,
  listItemIds,
  fillMissingBaseSha,
  listOutcomes,
  nextItem,
  openLedger,
  resetAttemptSteps,
  recordEvent,
  runningStepOf,
  getStep,
  unexitedStartLastEvent,
  writeOutcome,
  type Ledger,
  type RunKind,
  listMemoryOutcomes,
} from "./ledger/db.js";
import { formatRedactedLine } from "./log-line.js";
import { exportRun } from "./runlog.js";
import { planItems } from "./scouts/debt.js";
import { buildMemoryIndex } from "./memory/retrieve.js";
import { importHumanDecisions } from "./memory/decisions.js";
import { checkPausedRules } from "./memory/pause.js";
import { readOutcomeDetail } from "./memory/detail.js";

export interface NightOptions {
  argv: string[];
  env: Env;
  repoRoot: string;
  clients?: { github: GithubApi; sonar: SonarApi };
  crew?: Partial<CrewEnv>;
  listProcesses?: () => Promise<string>;
  killProcess?: (pid: number) => void;
  tirionVersion?: (bin: string) => Promise<string>;
  heartbeatMs?: number;
  heartbeatTimers?: HeartbeatTimers;
  out?: (text: string) => void;
}

export function runKindOf(runId: string): RunKind {
  for (const kind of ["chaos", "test", "demo"] as const) {
    if (runId.startsWith(`${kind}-`)) return kind;
  }
  return "night";
}

export function defaultRunId(now = new Date()): string {
  return `night-${runDateOf(now)}`;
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

const VERSION_TIMEOUT_MS = 10_000;
const CRASH_LOOP_AT = 2;

function tirionVersionDefault(bin: string): Promise<string> {
  return new Promise((resolvePromise) => {
    execFile(bin, ["--version"], { timeout: VERSION_TIMEOUT_MS }, (err, stdout) => {
      resolvePromise(err ? "unknown" : firstLine(String(stdout)));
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
    if (kind === "night" && row.interruptedCount >= CRASH_LOOP_AT) {
      writeOutcome(ledger, {
        itemId: row.itemId,
        attempt: row.attempt,
        verdict: "REJECT",
        reasonCode: "CRASH_LOOP",
      });
      continue;
    }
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

export function dataDirOf(repoRoot: string, env: Env): string {
  const base = join(repoRoot, ".nightshift");
  return env.DEBT_CREW_FAKES === "1" ? join(base, "demo") : base;
}

const SCOUT_REFILL_BELOW = 5;
const EMPTY_QUEUE_POLL_MS = 15 * 60_000;

async function scoutAndQueue(
  ledger: Ledger,
  crew: CrewEnv,
  runId: string,
  baseSha: string,
  paused: string[],
): Promise<number> {
  const { config } = crew;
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
    pausedRules: paused,
  });
  for (const item of planned) {
    insertItem(ledger, {
      id: item.id,
      runId,
      ruleKey: item.rule,
      file: item.file,
      issueKeys: item.issues.map((i) => i.key),
      baseSha,
      severity: item.severity,
    });
  }
  return planned.length;
}

async function planIfNeeded(
  ledger: Ledger,
  crew: CrewEnv,
  runId: string,
  paused: string[],
  env: Env,
): Promise<void> {
  if (hasRankedQueued(ledger, paused)) return;
  try {
    crew.agentModel ??= createAgentModel(crew.config, env);
    await planQueue(
      ledger,
      {
        provider: crew.agentModel,
        modelId: crew.config.models.agent,
        prices: crew.config.models.prices,
        runId,
        targetDir: targetDir(crew),
      },
      paused,
    );
  } catch (e) {
    recordEvent(ledger, {
      runId,
      type: "dispatcher_fallback",
      detail: { kind: e instanceof Error ? e.name : "error" },
    });
  }
}

export async function runNight(options: NightOptions): Promise<number> {
  const out = options.out ?? ((t: string) => process.stdout.write(t));
  const { values } = parseArgs({
    args: options.argv,
    options: {
      config: { type: "string" },
      "run-id": { type: "string" },
      "max-items": { type: "string" },
      until: { type: "string" },
    },
  });
  const nowMs = options.crew?.nowMs ?? Date.now;
  const now = (): Date => new Date(nowMs());
  const sleep = options.crew?.sleep ?? defaultSleep;
  const runId = values["run-id"] ?? defaultRunId(now());
  const kind = runKindOf(runId);
  const dataDir = dataDirOf(options.repoRoot, options.env);
  mkdirSync(dataDir, { recursive: true });
  const secrets: string[] = [];
  const ledger = openLedger(join(dataDir, "ledger.sqlite"), {
    now: () => new Date(nowMs()).toISOString(),
    onEvent: (e) => console.log(formatRedactedLine(e, secrets)),
  });

  let stopHeartbeat = (): void => {};
  const exit = (code: number): number => {
    stopHeartbeat();
    recordEvent(ledger, { runId, type: "process_exited", detail: { code } });
    try {
      exportRun(ledger, runId, join(dataDir, "runs", runId), secrets);
    } catch (e) {
      out(`run export failed: ${e instanceof Error ? e.message : String(e)}\n`);
    }
    closeLedger(ledger);
    return code;
  };

  let config: Config;
  let window: RunWindow;
  try {
    config = loadConfig(resolve(values.config ?? "debt-crew.config.json"), options.env);
    window = windowFor(kind, now(), {
      start: config.window.start,
      drainBy: config.window.drainBy,
      timeoutSeconds: config.tirion.timeoutSeconds,
      sonarTimeoutMinutes: config.sonar.timeoutMinutes,
      until: values.until,
    });
  } catch (e) {
    if (e instanceof ConfigError) {
      out(`${e.message}\n`);
      return exit(EXIT_CONFIG);
    }
    if (e instanceof Error && /^(--until|invalid time)/.test(e.message)) {
      out(`${e.message}\n`);
      return exit(EXIT_CONFIG);
    }
    throw e;
  }

  if (kind === "night" && window.start !== null && now() < window.start) {
    closeLedger(ledger);
    return 0;
  }

  secrets.push(config.env.githubToken, config.env.sonarToken);
  createRun(ledger, runId, kind);
  const stoppedAt = unexitedStartLastEvent(ledger);
  if (stoppedAt !== null) {
    recordEvent(ledger, { runId, type: "stopped_between", detail: { from: stoppedAt, to: ledger.now() } });
  }
  const repairRounds = effectiveRepairRounds(ledger, config.repair);
  const hint = effectiveHint(ledger);
  const version = await (options.tirionVersion ?? tirionVersionDefault)(config.tirion.bin);
  recordEvent(ledger, {
    runId,
    type: "process_started",
    detail: {
      pid: process.pid,
      tirionVersion: firstLine(version),
      repairRounds,
      hint,
      minutesBetweenItems: config.window.minutesBetweenItems ?? 0,
    },
  });
  let inFlight: string | null = null;
  stopHeartbeat = startHeartbeat(
    () =>
      recordEvent(ledger, {
        runId,
        type: "heartbeat",
        detail: {
          queued: countQueued(ledger),
          inFlightItem: inFlight,
          step: inFlight === null ? null : runningStepOf(ledger, inFlight),
        },
      }),
    options.heartbeatMs ?? HEARTBEAT_MS,
    options.heartbeatTimers,
  );
  try {
    const maxItems = values["max-items"] === undefined ? config.tirion.runsPerNight : Number(values["max-items"]);
    if (!Number.isInteger(maxItems) || maxItems < 0) throw new Error("--max-items must be a non-negative integer");

    const crew: CrewEnv = {
      config,
      repoRoot: options.repoRoot,
      dataDir,
      workDir: config.workDir,
      hint,
      window: { drainBy: window.drainBy, attemptCutoff: window.attemptCutoff },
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
    await importHumanDecisions(ledger, crew.github, runId);
    const memoryRows = listMemoryOutcomes(ledger);
    crew.memoryIndex ??= buildMemoryIndex(memoryRows);
    recordEvent(ledger, {
      runId,
      type: "memory_snapshot",
      detail: { rows: memoryRows.length, hash: crew.memoryIndex.snapshot },
    });
    const baseSha = await prepare(ledger, crew, runId);
    fillMissingBaseSha(ledger, baseSha);

    const pausedNow = () => checkPausedRules(ledger, runId, now());
    const deps = createRealDeps(crew);
    const closed = new Set(closedInRun(ledger, runId));
    const startedLate = window.drainBy !== null && now() >= window.drainBy;
    const pauseBetweenItems = async (): Promise<void> => {
      const minutes = config.window.minutesBetweenItems ?? 0;
      if (minutes <= 0) return;
      const configuredMs = minutes * 60_000;
      const waitMs =
        window.attemptCutoff === null ? configuredMs : Math.min(configuredMs, window.attemptCutoff.getTime() - nowMs());
      if (waitMs <= 0) return;
      recordEvent(ledger, {
        runId,
        type: "paced_wait",
        detail: { minutes: waitMs / 60_000, reason: "configured pause between issues" },
      });
      await sleep(waitMs);
    };
    let firstPass = true;
    // Set after a closeout; the wait happens only once there is a next item to start.
    let pauseDue = false;
    for (;;) {
      const afterDrain = window.drainBy !== null && now() >= window.drainBy;
      if (afterDrain && !(firstPass && startedLate)) break;
      const canStart = canStartAttempt(window, now());
      if (canStart && countQueued(ledger) < SCOUT_REFILL_BELOW) {
        await scoutAndQueue(ledger, crew, runId, baseSha, pausedNow().map((p) => p.ruleKey));
      }
      firstPass = false;
      if (closed.size >= maxItems) return exit(0);

      if (canStart) await planIfNeeded(ledger, crew, runId, pausedNow().map((p) => p.ruleKey), options.env);
      const item = nextItem(ledger, pausedNow().map((p) => p.ruleKey));
      const fixerOpen = fixerAvailable(ledger, runId, config.tirion.runsPerNight);
      if (item && (item.status === "claimed" || (canStart && fixerOpen))) {
        if (pauseDue && item.status !== "claimed") {
          pauseDue = false;
          await pauseBetweenItems();
          // The window may have closed during the wait, so decide again.
          continue;
        }
        inFlight = item.id;
        try {
          const crashed = listOutcomes(ledger, item.id).some((o) => o.reasonCode === "CRASH_LOOP");
          if (!crashed) {
            await runItemAttempts(ledger, deps, { itemId: item.id, runId }, {
              readDetail: (ctx) => readOutcomeDetail(ctx, targetDir(crew)),
              maxRounds: repairRounds,
              canStartRepair: () =>
                canStartAttempt(window, now()) && fixerAvailable(ledger, runId, config.tirion.runsPerNight),
            });
          }
          const claimedResult = getStep(ledger, { itemId: item.id, attempt: 1, step: "claimed" })?.result;
          if (isNotOk(claimedResult ?? null)) {
            resetAttemptSteps(ledger, item.id, 1);
            continue;
          }
          await closeout(ledger, crew, item.id, runId);
        } finally {
          inFlight = null;
        }
        closed.add(item.id);
        if (startedLate) break;
        pauseDue = kind !== "demo";
        continue;
      }
      if (item && !(canStart && !fixerOpen)) {
        // A queued item that may no longer start: only the window end is left.
        break;
      }
      if (item) {
        // The fixer budget is spent or the fixer is stopped: wait out the window.
        if (kind === "demo" || window.attemptCutoff === null) return exit(0);
        const wait = Math.min(EMPTY_QUEUE_POLL_MS, window.attemptCutoff.getTime() - nowMs());
        await sleep(Math.max(wait, 1));
        continue;
      }
      if (kind === "demo" || window.attemptCutoff === null) return exit(0);
      if (!canStart) break;
      recordEvent(ledger, { runId, type: "queue_empty" });
      const wait = Math.min(EMPTY_QUEUE_POLL_MS, window.attemptCutoff.getTime() - nowMs());
      await sleep(Math.max(wait, 1));
    }
    recordEvent(ledger, { runId, type: "window_end" });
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
