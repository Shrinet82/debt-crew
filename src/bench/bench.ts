import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { EXIT_CONFIG } from "../config.js";
import { closeout } from "../crew/closeout.js";
import { runItemAttempts } from "../crew/repair.js";
import { targetDir } from "../crew/env.js";
import { effectiveHint, resolveHint } from "../adapt/effective.js";
import { crewNumber, DEFAULT_HINT, HINT_NAMES, isHintName } from "../agents/hints.js";
import { prepare } from "../crew/prepare.js";
import { createRealDeps } from "../crew/steps.js";
import { canStartAttempt } from "../crew/window.js";
import {
  closedInRun,
  fixerAvailable,
  getFixerState,
  getItem,
  hasAttemptSteps,
  resumeFixer,
  insertItem,
  insertSetItems,
  listMemoryOutcomes,
  listRejectedItems,
  listSetItems,
  MAIN_SET,
  listUnattemptedQueued,
  recordEvent,
  type Ledger,
} from "../ledger/db.js";
import { importHumanDecisions } from "../memory/decisions.js";
import { SKIPPED_REASON, type LessonsMode } from "../memory/lessons.js";
import { readOutcomeDetail } from "../memory/detail.js";
import { buildMemoryIndex } from "../memory/retrieve.js";
import { startupRepair, type NightOptions } from "../night.js";
import { startBenchRun } from "./run-setup.js";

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

/** Kind of a hint compare run in its `bench_config` event. */
export const HINT_KIND = "prompt_hint";

/** "repair" for a repair replay run, "prompt_hint" for a hint compare run, "pairs" for a with/without run, null when the label has no run config. */
export function readBenchKind(ledger: Ledger, label: string): string | null {
  const d = readBenchConfigDetail(ledger, label);
  if (d === null) return null;
  if (d.kind === REPAIR_KIND) return REPAIR_KIND;
  return d.kind === HINT_KIND ? HINT_KIND : "pairs";
}

/** The hint variant a hint compare run put in its with arm, or null for any other run. */
export function readBenchHint(ledger: Ledger, label: string): string | null {
  const d = readBenchConfigDetail(ledger, label);
  return d !== null && d.kind === HINT_KIND && typeof d.variant === "string" ? d.variant : null;
}

/** The hint in the without arm of a hint compare run; runs that did not store it used the baseline. */
export function readBenchAgainst(ledger: Ledger, label: string): string {
  const against = readBenchConfigDetail(ledger, label)?.against;
  return typeof against === "string" ? against : DEFAULT_HINT;
}

const COMPARE_MODES: readonly string[] = ["hint"];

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

/** For a caller that runs a test in-process over one or more invocations of the same label. */
export interface BenchControl {
  /** Asked before a pair neither of whose copies has started; false ends the run there. */
  mayStartPair: () => boolean;
}

export async function runBench(options: NightOptions, control?: BenchControl): Promise<number> {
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
      compare: { type: "string" },
      variant: { type: "string" },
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
  const compareFlag = values.compare;
  if (compareFlag !== undefined && !COMPARE_MODES.includes(compareFlag)) {
    out("--compare must be hint\n");
    return EXIT_CONFIG;
  }
  const hintMode = compareFlag === "hint";
  const variant = values.variant;
  const knownForm = (isHintName(variant) && variant !== DEFAULT_HINT) || crewNumber(variant) !== null;
  if (hintMode ? !knownForm : variant !== undefined) {
    out(hintMode ? `--variant must be one of ${HINT_NAMES.filter((n) => n !== DEFAULT_HINT).join(", ")} or crew-<n>\n` : "--variant needs --compare hint\n");
    return EXIT_CONFIG;
  }
  const runId = benchRunId(label);
  let reserved: string[] = [];
  let against: string = DEFAULT_HINT;
  let launched = 0;
  const started = startBenchRun(
    options,
    { runId, label, config: values.config, until: values.until, resumable: control !== undefined },
    {
      refuse: (ledger) => {
        const existing = readBenchKind(ledger, label);
        if (existing === REPAIR_KIND) return `label ${label} is a repair replay run\n`;
        if (existing === HINT_KIND && !hintMode) return `label ${label} is a hint compare run\n`;
        if (existing !== null && existing !== HINT_KIND && hintMode) return `label ${label} is a with/without bench run\n`;
        if (hintMode && existing === HINT_KIND && readBenchHint(ledger, label) !== variant) {
          return `label ${label} compares another hint variant\n`;
        }
        if (hintMode) {
          if (resolveHint(ledger, variant).name !== variant) return `unknown hint variant ${variant}\n`;
          against = existing === HINT_KIND ? readBenchAgainst(ledger, label) : effectiveHint(ledger);
          if (against === variant) return `hint ${variant} is already in use; nothing to compare\n`;
        }
        reserved = listSetItems(ledger, setName);
        // A resumed test gets a full budget on top of what earlier invocations used.
        launched = control === undefined ? 0 : getFixerState(ledger, runId).runsUsed;
        return reserved.length === 0 ? `no reserved items in set ${setName}; run bench:reserve first\n` : null;
      },
      configure: (loaded) => {
        const maxRounds = repairRoundsOf(repairFlag, loaded.repair.maxRounds);
        return {
          ...loaded,
          repair: { ...loaded.repair, maxRounds },
          tirion: { ...loaded.tirion, runsPerNight: launched + 2 * reserved.length * (1 + maxRounds) },
          memory: {
            ...loaded.memory,
            lessons: (lessonsFlag as LessonsMode | undefined) ?? (hintMode ? "off" : loaded.memory.lessons),
          },
        };
      },
    },
    out,
  );
  if (typeof started === "number") return started;
  const { ledger, crew, window, now, exit } = started;
  if (!ledger.db.prepare("SELECT 1 FROM events WHERE run_id = ? AND type = 'bench_config'").get(runId)) {
    recordEvent(ledger, {
      runId,
      type: "bench_config",
      detail: {
        ...(hintMode ? { kind: HINT_KIND, variant: variant as string, against } : {}),
        set: setName,
        lessons: crew.config.memory.lessons,
        repair: crew.config.repair.maxRounds,
      },
    });
  }
  if (hintMode) {
    crew.compareHint = variant as string;
    crew.againstHint = against;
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
    if (control) resumeFixer(ledger, runId);
    const begun = (id: string): boolean => closed.has(id) || hasAttemptSteps(ledger, id, 1);
    for (const [index, id] of copies.entries()) {
      if (closed.has(id)) continue;
      // The two copies of an item are next to each other.
      if (control && index % 2 === 0 && !copies.slice(index, index + 2).some(begun) && !control.mayStartPair()) break;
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
