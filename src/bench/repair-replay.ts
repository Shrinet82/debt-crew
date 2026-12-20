import { parseArgs } from "node:util";
import { commitExists } from "../clients/git.js";
import { EXIT_CONFIG } from "../config.js";
import { closeout } from "../crew/closeout.js";
import { targetDir, worktreePath } from "../crew/env.js";
import { prepare } from "../crew/prepare.js";
import { asNumber, asRecord, asString } from "../crew/pure.js";
import { FIRST_ATTEMPT, REPAIRABLE_REASONS, runItemAttempts } from "../crew/repair.js";
import { createRealDeps } from "../crew/steps.js";
import { canStartAttempt } from "../crew/window.js";
import {
  closedInRun,
  copyAttemptSteps,
  finishStep,
  fixerAvailable,
  getItem,
  getStep,
  hasAttemptSteps,
  insertItem,
  recordEvent,
  writeOutcome,
  type Json,
  type Ledger,
} from "../ledger/db.js";
import { readOutcomeDetail } from "../memory/detail.js";
import { startupRepair, type NightOptions } from "../night.js";
import { benchRunId, LABEL_PATTERN, readBenchConfigDetail, REPAIR_KIND } from "./bench.js";
import { startBenchRun } from "./run-setup.js";

export const REPAIR_ARM = "repair";
export const REPAIR_ROUNDS = 1;
export const MISSING_COMMIT = "missing_commit";

/** A failed first attempt to replay one repair round on. */
export interface ReplaySource {
  itemId: string;
  attempt: number;
  reason: string;
  /** The original item: the source itself, or what the source bench copy was copied from. */
  rootId: string;
  fixSha: string;
}

export interface ExcludedSource {
  itemId: string;
  attempt: number;
  reason: string;
  why: string;
}

export interface Corpus {
  sources: ReplaySource[];
  excluded: ExcludedSource[];
}

export const repairCopyId = (sourceItemId: string, label: string): string => `${sourceItemId}-${label}-${REPAIR_ARM}`;

export interface RepairCandidate {
  itemId: string;
  attempt: number;
  reason: string;
  benchOf: string | null;
}

/**
 * First attempts rejected for a repairable reason, on live items and bench copies but not on
 * repair-replay copies, by item id.
 */
export function listRepairCandidates(ledger: Ledger): RepairCandidate[] {
  const marks = REPAIRABLE_REASONS.map(() => "?").join(", ");
  const rows = ledger.db
    .prepare(
      `SELECT o.item_id, o.attempt, o.reason_code, i.bench_of FROM outcomes o JOIN items i ON i.id = o.item_id
       WHERE o.verdict = 'REJECT' AND o.attempt = ? AND o.reason_code IN (${marks})
         AND (i.bench_arm IS NULL OR i.bench_arm <> ?)
       ORDER BY o.item_id, o.attempt`,
    )
    .all(FIRST_ATTEMPT, ...REPAIRABLE_REASONS, REPAIR_ARM) as {
    item_id: string;
    attempt: number;
    reason_code: string;
    bench_of: string | null;
  }[];
  return rows.map((r) => ({ itemId: r.item_id, attempt: r.attempt, reason: r.reason_code, benchOf: r.bench_of }));
}

/** The fix commit of an attempt, or null when its `fixed` step did not commit one. */
export function fixShaOf(ledger: Ledger, itemId: string, attempt: number): string | null {
  const fixed = asRecord(getStep(ledger, { itemId, attempt, step: "fixed" })?.result);
  return fixed.ok === true ? asString(fixed.sha) : null;
}

/**
 * The replay corpus in item order: candidates whose fix commit the target repo still has, up to
 * `limit`. Candidates seen before the limit is reached without a commit are excluded.
 */
export async function selectCorpus(
  ledger: Ledger,
  hasCommit: (sha: string) => Promise<boolean>,
  limit?: number,
): Promise<Corpus> {
  const sources: ReplaySource[] = [];
  const excluded: ExcludedSource[] = [];
  for (const c of listRepairCandidates(ledger)) {
    if (limit !== undefined && sources.length >= limit) break;
    const sha = fixShaOf(ledger, c.itemId, c.attempt);
    if (sha === null || !(await hasCommit(sha))) {
      excluded.push({ itemId: c.itemId, attempt: c.attempt, reason: c.reason, why: MISSING_COMMIT });
      continue;
    }
    sources.push({ itemId: c.itemId, attempt: c.attempt, reason: c.reason, rootId: c.benchOf ?? c.itemId, fixSha: sha });
  }
  return { sources, excluded };
}

function parseSource(raw: unknown): ReplaySource | null {
  const r = asRecord(raw as Json);
  const itemId = asString(r.itemId);
  const attempt = asNumber(r.attempt);
  const reason = asString(r.reason);
  const rootId = asString(r.rootId);
  const fixSha = asString(r.fixSha);
  if (itemId === null || attempt === null || reason === null || rootId === null || fixSha === null) return null;
  return { itemId, attempt, reason, rootId, fixSha };
}

function parseExcluded(raw: unknown): ExcludedSource | null {
  const r = asRecord(raw as Json);
  const itemId = asString(r.itemId);
  const attempt = asNumber(r.attempt);
  const reason = asString(r.reason);
  const why = asString(r.why);
  if (itemId === null || attempt === null || reason === null || why === null) return null;
  return { itemId, attempt, reason, why };
}

const present = <T>(x: T | null): x is T => x !== null;

/** The corpus stored at the start of a label's repair run, or null when the label has none. */
export function readStoredCorpus(ledger: Ledger, label: string): Corpus | null {
  const d = readBenchConfigDetail(ledger, label);
  if (d === null || d.kind !== REPAIR_KIND) return null;
  return {
    sources: Array.isArray(d.sources) ? d.sources.map(parseSource).filter(present) : [],
    excluded: Array.isArray(d.excluded) ? d.excluded.map(parseExcluded).filter(present) : [],
  };
}

function isSeeded(ledger: Ledger, copy: string): boolean {
  return (
    ledger.db.prepare("SELECT 1 AS one FROM events WHERE type = 'repair_seeded' AND item_id = ? LIMIT 1").get(copy) !==
    undefined
  );
}

/** What the memory step stores when nothing was retrieved: used when a source attempt kept no memory row. */
export const EMPTY_MEMORY: Json = { snapshot: "", examples: [], withMemory: false };

export interface SeedTarget {
  source: ReplaySource;
  label: string;
  runId: string;
  /** The copy's own worktree path, written into its copied `worktree` step. */
  worktree: string;
}

/**
 * Creates the copy item of a source and imports the source attempt's step rows as its attempt 1,
 * with its verdict as the outcome. Safe to repeat. Returns the copy id.
 */
export function seedCopy(ledger: Ledger, target: SeedTarget): string {
  const { source, label, runId } = target;
  const copy = repairCopyId(source.itemId, label);
  ledger.db.transaction(() => {
    if (isSeeded(ledger, copy)) return;
    const original = getItem(ledger, source.itemId);
    if (!original) throw new Error(`unknown source item ${source.itemId}`);
    insertItem(ledger, {
      id: copy,
      runId,
      ruleKey: original.ruleKey,
      file: original.file,
      issueKeys: original.issueKeys,
      baseSha: original.baseSha,
      severity: original.severity,
      benchOf: source.rootId,
      benchLabel: label,
      benchArm: REPAIR_ARM,
    });
    copyAttemptSteps(
      ledger,
      { itemId: source.itemId, attempt: source.attempt },
      { itemId: copy, attempt: FIRST_ATTEMPT },
      (step, result) =>
        step === "worktree" && typeof result === "object" && result !== null && !Array.isArray(result)
          ? { ...result, path: target.worktree }
          : result,
    );
    const memory = getStep(ledger, { itemId: copy, attempt: FIRST_ATTEMPT, step: "memory" });
    if (memory?.status !== "done") {
      finishStep(ledger, { itemId: copy, attempt: FIRST_ATTEMPT, step: "memory" }, "done", EMPTY_MEMORY);
    }
    // No diff: the source outcome already teaches memory and lessons; the copy must not repeat it.
    writeOutcome(
      ledger,
      { itemId: copy, attempt: FIRST_ATTEMPT, verdict: "REJECT", reasonCode: source.reason },
      { runId, ruleKey: original.ruleKey, file: original.file },
    );
    recordEvent(ledger, {
      runId,
      type: "repair_seeded",
      itemId: copy,
      attempt: FIRST_ATTEMPT,
      detail: {
        sourceItem: source.itemId,
        sourceAttempt: source.attempt,
        reason: source.reason,
        fixSha: source.fixSha,
        memory: memory?.status === "done" ? "copied" : "empty",
      },
    });
  })();
  return copy;
}

export interface RepairReplayOptions extends NightOptions {
  /** Whether the target repo has a commit; defaults to `git cat-file -e <sha>^{commit}`. */
  hasCommit?: (repoDir: string, sha: string) => Promise<boolean>;
}

export function parseLimit(raw: string | undefined): number | null | undefined {
  if (raw === undefined) return undefined;
  return /^[1-9]\d*$/.test(raw) ? Number(raw) : null;
}

export async function runRepairReplay(options: RepairReplayOptions): Promise<number> {
  const out = options.out ?? ((t: string) => process.stdout.write(t));
  const { values } = parseArgs({
    args: options.argv,
    options: {
      config: { type: "string" },
      label: { type: "string" },
      limit: { type: "string" },
      until: { type: "string" },
    },
  });
  const label = values.label ?? "";
  if (!LABEL_PATTERN.test(label)) {
    out("--label must be lowercase letters, digits and -\n");
    return EXIT_CONFIG;
  }
  const limit = parseLimit(values.limit);
  if (limit === null) {
    out("--limit must be a positive integer\n");
    return EXIT_CONFIG;
  }
  const runId = benchRunId(label);
  const started = startBenchRun(
    options,
    { runId, label, config: values.config, until: values.until },
    {
      refuse: (ledger) => {
        const existing = readBenchConfigDetail(ledger, label);
        return existing !== null && existing.kind !== REPAIR_KIND ? `label ${label} is a with/without bench run\n` : null;
      },
      configure: (loaded) => ({ ...loaded, repair: { ...loaded.repair, maxRounds: REPAIR_ROUNDS } }),
    },
    out,
  );
  if (typeof started === "number") return started;
  const { ledger, window, now, exit } = started;
  let crew = started.crew;
  try {
    await startupRepair(
      ledger,
      runId,
      "test",
      crew.config.workDir,
      options.listProcesses ?? (async () => ""),
      options.killProcess ?? (() => {}),
    );
    await prepare(ledger, crew, runId);
    const target = targetDir(crew);
    const hasCommit = options.hasCommit ?? commitExists;
    let corpus = readStoredCorpus(ledger, label);
    if (corpus === null) {
      corpus = await selectCorpus(ledger, (sha) => hasCommit(target, sha), limit);
      recordEvent(ledger, {
        runId,
        type: "bench_config",
        detail: {
          kind: REPAIR_KIND,
          label,
          corpus: corpus.sources.length,
          limit: limit ?? null,
          repair: REPAIR_ROUNDS,
          sources: corpus.sources as unknown as Json,
          excluded: corpus.excluded as unknown as Json,
        },
      });
    }
    // One repair launch per source, with room for the fixer's single retry.
    crew = {
      ...crew,
      config: { ...crew.config, tirion: { ...crew.config.tirion, runsPerNight: 2 * corpus.sources.length } },
    };
    const runsPerNight = crew.config.tirion.runsPerNight;
    const deps = createRealDeps(crew);
    const closed = new Set(closedInRun(ledger, runId));
    for (const source of corpus.sources) {
      const copy = repairCopyId(source.itemId, label);
      if (closed.has(copy)) continue;
      if (!hasAttemptSteps(ledger, copy, FIRST_ATTEMPT + 1) && !canStartAttempt(window, now())) {
        recordEvent(ledger, { runId, type: "window_end" });
        break;
      }
      seedCopy(ledger, { source, label, runId, worktree: worktreePath(crew, copy) });
      await runItemAttempts(ledger, deps, { itemId: copy, runId }, {
        readDetail: (ctx) => readOutcomeDetail(ctx, target),
        maxRounds: REPAIR_ROUNDS,
        canStartRepair: () => canStartAttempt(window, now()) && fixerAvailable(ledger, runId, runsPerNight),
      });
      if (!hasAttemptSteps(ledger, copy, FIRST_ATTEMPT + 1) && !canStartAttempt(window, now())) {
        recordEvent(ledger, { runId, type: "window_end", itemId: copy });
      }
      await closeout(ledger, crew, copy, runId);
    }
    return exit(0);
  } catch (e) {
    out(`${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
    return exit(1);
  }
}
