import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createGithubClient } from "../clients/github.js";
import { createSonarClient } from "../clients/sonar.js";
import { ConfigError, EXIT_CONFIG, loadConfig } from "../config.js";
import { closeout } from "../crew/closeout.js";
import { runItemAttempts } from "../crew/repair.js";
import { targetDir, type CrewEnv } from "../crew/env.js";
import { prepare } from "../crew/prepare.js";
import { createRealDeps } from "../crew/steps.js";
import { canStartAttempt, windowFor, type RunWindow } from "../crew/window.js";
import {
  closedInRun,
  closeLedger,
  createRun,
  fixerAvailable,
  getItem,
  insertItem,
  insertSetItems,
  listMemoryOutcomes,
  listRejectedItems,
  listSetItems,
  MAIN_SET,
  listUnattemptedQueued,
  openLedger,
  recordEvent,
  runHasExited,
  type Ledger,
} from "../ledger/db.js";
import { formatRedactedLine } from "../log-line.js";
import { importHumanDecisions } from "../memory/decisions.js";
import { SKIPPED_REASON, type LessonsMode } from "../memory/lessons.js";
import { readOutcomeDetail } from "../memory/detail.js";
import { buildMemoryIndex } from "../memory/retrieve.js";
import { dataDirOf, startupRepair, type NightOptions } from "../night.js";
import { exportRun } from "../runlog.js";

export const RESERVE_SALT = "20261217";
export const LABEL_PATTERN = /^[a-z0-9-]+$/;
export type Arm = "with" | "without";
const LESSON_MODES: readonly string[] = ["off", "promoted", "candidate"];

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
  const existing = listSetItems(ledger, MAIN_SET);
  if (existing.length > 0) return { created: false, ids: existing };
  const ids = reserveOrder(listUnattemptedQueued(ledger, ruleKey)).slice(0, count);
  insertSetItems(ledger, MAIN_SET, ids);
  return { created: true, ids };
}

/** Reserves items that were rejected (on the item or a bench copy) into a named set; a set is reserved once. */
export function reserveFromRejected(ledger: Ledger, setName: string, count?: number): ReserveResult {
  const existing = listSetItems(ledger, setName);
  if (existing.length > 0) return { created: false, ids: existing };
  const ordered = reserveOrder(listRejectedItems(ledger, SKIPPED_REASON));
  const ids = count === undefined ? ordered : ordered.slice(0, count);
  insertSetItems(ledger, setName, ids);
  return { created: true, ids };
}

export const SET_PATTERN = /^[a-z0-9-]+$/;

export interface BenchConfig {
  set: string;
  lessons: string | null;
}

const REPAIR_FLAGS: Readonly<Record<string, number>> = { on: 1, off: 0 };

/** Repair rounds of a run: `--repair on|off` when given, else the configured rounds. */
export function repairRoundsOf(flag: string | undefined, configured: number): number {
  return flag === undefined ? configured : (REPAIR_FLAGS[flag] ?? configured);
}

/** Repair rounds stored at the start of a label's run, or null for runs that did not store them. */
export function readBenchRepair(ledger: Ledger, label: string): number | null {
  const row = ledger.db
    .prepare("SELECT detail FROM events WHERE run_id = ? AND type = 'bench_config' ORDER BY id LIMIT 1")
    .get(benchRunId(label)) as { detail: string | null } | undefined;
  if (!row || row.detail === null) return null;
  const d = JSON.parse(row.detail) as { repair?: unknown };
  return typeof d.repair === "number" ? d.repair : null;
}

/** Kind of a repair replay run in its `bench_config` event. */
export const REPAIR_KIND = "repair";

/** The detail of the first `bench_config` event of a label's run, or null when there is none. */
export function readBenchConfigDetail(ledger: Ledger, label: string): Record<string, unknown> | null {
  const row = ledger.db
    .prepare("SELECT detail FROM events WHERE run_id = ? AND type = 'bench_config' ORDER BY id LIMIT 1")
    .get(benchRunId(label)) as { detail: string | null } | undefined;
  if (!row || row.detail === null) return null;
  const d = JSON.parse(row.detail) as unknown;
  return typeof d === "object" && d !== null && !Array.isArray(d) ? (d as Record<string, unknown>) : null;
}

/** "repair" for a repair replay run, "pairs" for a with/without run, null when the label has no run config. */
export function readBenchKind(ledger: Ledger, label: string): string | null {
  const d = readBenchConfigDetail(ledger, label);
  if (d === null) return null;
  return d.kind === REPAIR_KIND ? REPAIR_KIND : "pairs";
}

/** Set and lessons mode stored at the start of a label's run; old runs read as set main. */
export function readBenchConfig(ledger: Ledger, label: string): BenchConfig {
  const row = ledger.db
    .prepare("SELECT detail FROM events WHERE run_id = ? AND type = 'bench_config' ORDER BY id LIMIT 1")
    .get(benchRunId(label)) as { detail: string | null } | undefined;
  if (!row || row.detail === null) return { set: MAIN_SET, lessons: null };
  const d = JSON.parse(row.detail) as { set?: unknown; lessons?: unknown };
  return {
    set: typeof d.set === "string" ? d.set : MAIN_SET,
    lessons: typeof d.lessons === "string" ? d.lessons : null,
  };
}

export function armOrder(itemId: string, label: string): Arm[] {
  return sha256(`${itemId}:${label}`)[0]! % 2 === 0 ? ["with", "without"] : ["without", "with"];
}

export const copyId = (itemId: string, label: string, arm: Arm): string => `${itemId}-${label}-${arm}`;

export function benchRunId(label: string): string {
  return `test-bench-${label}`;
}

/** Creates the copy items of a label in run order; safe to repeat. Returns their ids. */
export function createCopies(ledger: Ledger, runId: string, label: string, setName: string = MAIN_SET): string[] {
  const out: string[] = [];
  for (const id of listSetItems(ledger, setName)) {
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
    options: {
      config: { type: "string" },
      label: { type: "string" },
      until: { type: "string" },
      set: { type: "string" },
      lessons: { type: "string" },
      repair: { type: "string" },
    },
  });
  const label = values.label ?? "";
  if (!LABEL_PATTERN.test(label)) {
    out("--label must be lowercase letters, digits and -\n");
    return EXIT_CONFIG;
  }
  const setName = values.set ?? MAIN_SET;
  if (!SET_PATTERN.test(setName)) {
    out("--set must be lowercase letters, digits and -\n");
    return EXIT_CONFIG;
  }
  const lessonsFlag = values.lessons;
  if (lessonsFlag !== undefined && !LESSON_MODES.includes(lessonsFlag)) {
    out("--lessons must be off, promoted or candidate\n");
    return EXIT_CONFIG;
  }
  const repairFlag = values.repair;
  if (repairFlag !== undefined && !(repairFlag in REPAIR_FLAGS)) {
    out("--repair must be on or off\n");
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
  if (readBenchKind(ledger, label) === REPAIR_KIND) {
    out(`label ${label} is a repair replay run\n`);
    closeLedger(ledger);
    return EXIT_CONFIG;
  }
  const reserved = listSetItems(ledger, setName);
  if (reserved.length === 0) {
    out(`no reserved items in set ${setName}; run bench:reserve first\n`);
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
    const loaded = loadConfig(resolve(values.config ?? "debt-crew.config.json"), options.env);
    const maxRounds = repairRoundsOf(repairFlag, loaded.repair.maxRounds);
    const config = {
      ...loaded,
      repair: { ...loaded.repair, maxRounds },
      tirion: { ...loaded.tirion, runsPerNight: 2 * reserved.length * (1 + maxRounds) },
      memory: { ...loaded.memory, lessons: (lessonsFlag as LessonsMode | undefined) ?? loaded.memory.lessons },
    };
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
  if (!ledger.db.prepare("SELECT 1 FROM events WHERE run_id = ? AND type = 'bench_config'").get(runId)) {
    recordEvent(ledger, {
      runId,
      type: "bench_config",
      detail: { set: setName, lessons: crew.config.memory.lessons, repair: crew.config.repair.maxRounds },
    });
  }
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
    const copies = createCopies(ledger, runId, label, setName);
    const deps = createRealDeps(crew);
    const closed = new Set(closedInRun(ledger, runId));
    for (const id of copies) {
      if (closed.has(id)) continue;
      if (!canStartAttempt(window, now()) && getItem(ledger, id)?.status === "queued") {
        recordEvent(ledger, { runId, type: "window_end" });
        break;
      }
      await runItemAttempts(ledger, deps, { itemId: id, runId }, {
        readDetail: (ctx) => readOutcomeDetail(ctx, targetDir(crew)),
        maxRounds: crew.config.repair.maxRounds,
        canStartRepair: () =>
          canStartAttempt(window, now()) && fixerAvailable(ledger, runId, crew.config.tirion.runsPerNight),
      });
      await closeout(ledger, crew, id, runId);
    }
    return exit(0);
  } catch (e) {
    out(`${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
    return exit(1);
  }
}
