import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createGithubClient } from "../clients/github.js";
import { createSonarClient } from "../clients/sonar.js";
import { ConfigError, EXIT_CONFIG, loadConfig } from "../config.js";
import { runAttempt } from "../crew/attempt.js";
import { closeout } from "../crew/closeout.js";
import { targetDir, type CrewEnv } from "../crew/env.js";
import { prepare } from "../crew/prepare.js";
import { createRealDeps } from "../crew/steps.js";
import { canStartAttempt, windowFor } from "../crew/window.js";
import {
  closedInRun,
  closeLedger,
  createRun,
  getItem,
  insertBenchmarkItems,
  insertItem,
  listBenchmarkItems,
  listMemoryOutcomes,
  listUnattemptedQueued,
  openLedger,
  recordEvent,
  runHasExited,
  type Ledger,
} from "../ledger/db.js";
import { formatRedactedLine } from "../log-line.js";
import { importHumanDecisions } from "../memory/decisions.js";
import { readOutcomeDetail } from "../memory/detail.js";
import { buildMemoryIndex } from "../memory/retrieve.js";
import { dataDirOf, startupRepair, type NightOptions } from "../night.js";
import { exportRun } from "../runlog.js";

export const RESERVE_SALT = "20261217";
export const LABEL_PATTERN = /^[a-z0-9-]+$/;
export type Arm = "with" | "without";

const sha256 = (text: string): Buffer => createHash("sha256").update(text).digest();

export function reserveOrder(ids: string[]): string[] {
  const keyed = ids.map((id) => ({ id, key: sha256(`${id}:${RESERVE_SALT}`).toString("hex") }));
  keyed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return keyed.map((k) => k.id);
}

export interface ReserveResult {
  created: boolean;
  ids: string[];
}

export function reserveBenchmark(ledger: Ledger, ruleKey: string, count: number): ReserveResult {
  const existing = listBenchmarkItems(ledger);
  if (existing.length > 0) return { created: false, ids: existing };
  const ids = reserveOrder(listUnattemptedQueued(ledger, ruleKey)).slice(0, count);
  insertBenchmarkItems(ledger, ids);
  return { created: true, ids };
}

export function armOrder(itemId: string, label: string): Arm[] {
  return sha256(`${itemId}:${label}`)[0]! % 2 === 0 ? ["with", "without"] : ["without", "with"];
}

export const copyId = (itemId: string, label: string, arm: Arm): string => `${itemId}-${label}-${arm}`;

export function benchRunId(label: string): string {
  return `test-bench-${label}`;
}

/** Creates the copy items of a label in run order; safe to repeat. Returns their ids. */
export function createCopies(ledger: Ledger, runId: string, label: string): string[] {
  const out: string[] = [];
  for (const id of listBenchmarkItems(ledger)) {
    const original = getItem(ledger, id);
    if (!original) continue;
    for (const arm of armOrder(id, label)) {
      const copy = copyId(id, label, arm);
      insertItem(ledger, {
        id: copy,
        runId,
        ruleKey: original.ruleKey,
        file: original.file,
        issueKeys: original.issueKeys,
        baseSha: original.baseSha,
        severity: original.severity,
        benchOf: id,
        benchLabel: label,
        benchArm: arm,
      });
      out.push(copy);
    }
  }
  return out;
}

export async function runBench(options: NightOptions): Promise<number> {
  const out = options.out ?? ((t: string) => process.stdout.write(t));
  const { values } = parseArgs({
    args: options.argv,
    options: { config: { type: "string" }, label: { type: "string" }, until: { type: "string" } },
  });
  const label = values.label ?? "";
  if (!LABEL_PATTERN.test(label)) {
    out("--label must be lowercase letters, digits and -\n");
    return EXIT_CONFIG;
  }
  const runId = benchRunId(label);
  const nowMs = options.crew?.nowMs ?? Date.now;
  const now = (): Date => new Date(nowMs());
  const dataDir = dataDirOf(options.repoRoot, options.env);
  mkdirSync(dataDir, { recursive: true });
  const secrets: string[] = [];
  const ledger = openLedger(join(dataDir, "ledger.sqlite"), {
    now: () => new Date(nowMs()).toISOString(),
    onEvent: (e) => console.log(formatRedactedLine(e, secrets)),
  });
  if (runHasExited(ledger, runId)) {
    out(`label ${label} already has a run\n`);
    closeLedger(ledger);
    return EXIT_CONFIG;
  }
  const reserved = listBenchmarkItems(ledger);
  if (reserved.length === 0) {
    out("no reserved items; run bench:reserve first\n");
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
  let window;
  try {
    const loaded = loadConfig(resolve(values.config ?? "debt-crew.config.json"), options.env);
    const config = { ...loaded, tirion: { ...loaded.tirion, runsPerNight: 2 * reserved.length } };
    window = windowFor("test", now(), {
      start: config.window.start,
      drainBy: config.window.drainBy,
      timeoutSeconds: config.tirion.timeoutSeconds,
      sonarTimeoutMinutes: config.sonar.timeoutMinutes,
      until: values.until,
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
  try {
    await startupRepair(
      ledger,
      runId,
      "test",
      crew.config.workDir,
      options.listProcesses ?? (async () => ""),
      options.killProcess ?? (() => {}),
    );
    await importHumanDecisions(ledger, crew.github, runId);
    const memoryRows = listMemoryOutcomes(ledger);
    crew.memoryIndex ??= buildMemoryIndex(memoryRows);
    recordEvent(ledger, {
      runId,
      type: "memory_snapshot",
      detail: { rows: memoryRows.length, hash: crew.memoryIndex.snapshot },
    });
    await prepare(ledger, crew, runId);
    const copies = createCopies(ledger, runId, label);
    const deps = createRealDeps(crew);
    const closed = new Set(closedInRun(ledger, runId));
    for (const id of copies) {
      if (closed.has(id)) continue;
      if (!canStartAttempt(window, now()) && getItem(ledger, id)?.status === "queued") {
        recordEvent(ledger, { runId, type: "window_end" });
        break;
      }
      await runAttempt(ledger, deps, { itemId: id, attempt: 1, runId }, {
        readDetail: (ctx) => readOutcomeDetail(ctx, targetDir(crew)),
      });
      await closeout(ledger, crew, id, runId);
    }
    return exit(0);
  } catch (e) {
    out(`${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
    return exit(1);
  }
}
