import {
  copyId,
  benchRunId,
  readBenchConfig,
  readBenchAgainst,
  readBenchHint,
  readBenchKind,
  readBenchRepair,
  REPAIR_KIND,
  type Arm,
} from "./bench.js";
import { totalTokens } from "../crew/pure.js";
import { listSetItems, type Ledger } from "../ledger/db.js";
import {
  computeBenchStats,
  type ArmResult,
  type BenchPair,
  type BenchStats,
} from "../memory/bench-stats.js";

export interface MemorySnapshot {
  rows: number | null;
  hash: string | null;
}

export interface CheckpointReport {
  label: string;
  stats: BenchStats;
  pairs: BenchPair[];
  snapshot: MemorySnapshot;
  set: string;
  lessons: string | null;
  /** The hint variant of the with arm in a hint compare run else null. */
  hint?: string | null;
  /** The hint of the without arm in a hint compare run; baseline when unset. */
  against?: string | null;
  /** Lesson ids shown in the with arm, per item. */
  lessonsShown: Record<string, string[]>;
  /** Repair rounds of the run, or null when the run did not store them. */
  repair?: number | null;
  /** Attempts each arm used, per item. */
  attempts?: Record<string, ArmAttempts>;
}

export interface ArmAttempts {
  with: number | null;
  without: number | null;
}

function secondsBetween(start: string | null, end: string | null): number | null {
  if (start === null || end === null) return null;
  const ms = Date.parse(end) - Date.parse(start);
  return Number.isFinite(ms) ? ms / 1000 : null;
}

/** The outcome of the last attempt of a copy: its final result. */
function lastOutcome(ledger: Ledger, id: string): { attempt: number; verdict: string; reason_code: string | null } | undefined {
  return ledger.db
    .prepare("SELECT attempt, verdict, reason_code FROM outcomes WHERE item_id = ? AND attempt >= 1 ORDER BY attempt DESC LIMIT 1")
    .get(id) as { attempt: number; verdict: string; reason_code: string | null } | undefined;
}

function readArm(ledger: Ledger, id: string): ArmResult | null {
  const outcome = lastOutcome(ledger, id);
  if (!outcome) return null;
  const events = ledger.db
    .prepare("SELECT detail FROM events WHERE item_id = ? AND type = 'model_usage' ORDER BY id")
    .all(id) as { detail: string | null }[];
  let tokens: number | null = null;
  for (const e of events) {
    const t = e.detail === null ? null : totalTokens(JSON.parse(e.detail));
    if (t !== null) tokens = (tokens ?? 0) + t;
  }
  const steps = ledger.db
    .prepare("SELECT first_started_utc, finished_utc FROM steps WHERE item_id = ? AND attempt BETWEEN 1 AND ? AND step = 'fixed' ORDER BY attempt")
    .all(id, outcome.attempt) as { first_started_utc: string | null; finished_utc: string | null }[];
  return {
    kept: outcome.verdict === "KEEP",
    reason: outcome.reason_code,
    tokens,
    seconds: sumSeconds(steps.map((s) => secondsBetween(s.first_started_utc, s.finished_utc))),
  };
}

/** The sum of the known durations, or null when none is known. */
export function sumSeconds(values: readonly (number | null)[]): number | null {
  const known = values.filter((v): v is number => v !== null);
  return known.length === 0 ? null : known.reduce((a, b) => a + b, 0);
}

/** Attempts each arm used per item, from the last attempt with an outcome; null when the arm has none. */
export function readAttempts(ledger: Ledger, label: string, setName: string): Record<string, ArmAttempts> {
  const out: Record<string, ArmAttempts> = {};
  for (const itemId of listSetItems(ledger, setName)) {
    const used = (arm: Arm): number | null => lastOutcome(ledger, copyId(itemId, label, arm))?.attempt ?? null;
    out[itemId] = { with: used("with"), without: used("without") };
  }
  return out;
}

export function readSnapshot(ledger: Ledger, label: string): MemorySnapshot {
  const row = ledger.db
    .prepare("SELECT detail FROM events WHERE run_id = ? AND type = 'memory_snapshot' ORDER BY id LIMIT 1")
    .get(benchRunId(label)) as { detail: string | null } | undefined;
  if (!row || row.detail === null) return { rows: null, hash: null };
  const d = JSON.parse(row.detail) as { rows?: unknown; hash?: unknown };
  return {
    rows: typeof d.rows === "number" ? d.rows : null,
    hash: typeof d.hash === "string" ? d.hash : null,
  };
}

/** Lesson ids shown in the with arm of each item of the label's set. */
export function readLessonsShown(ledger: Ledger, label: string, setName: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const itemId of listSetItems(ledger, setName)) {
    const row = ledger.db
      .prepare("SELECT detail FROM events WHERE item_id = ? AND type = 'memory_retrieved' ORDER BY id LIMIT 1")
      .get(copyId(itemId, label, "with")) as { detail: string | null } | undefined;
    const d = row?.detail ? (JSON.parse(row.detail) as { lessonIds?: unknown }) : {};
    out[itemId] = Array.isArray(d.lessonIds) ? d.lessonIds.filter((x): x is string => typeof x === "string") : [];
  }
  return out;
}

export function buildPairs(ledger: Ledger, label: string, setName?: string): BenchPair[] {
  const name = setName ?? readBenchConfig(ledger, label).set;
  return listSetItems(ledger, name).map((itemId) => {
    const side = (arm: Arm): ArmResult | null => readArm(ledger, copyId(itemId, label, arm));
    return { itemId, withResult: side("with"), withoutResult: side("without") };
  });
}

export function buildCheckpoint(ledger: Ledger, label: string): CheckpointReport {
  const config = readBenchConfig(ledger, label);
  const pairs = buildPairs(ledger, label, config.set);
  return {
    label,
    pairs,
    stats: computeBenchStats(pairs),
    snapshot: readSnapshot(ledger, label),
    set: config.set,
    lessons: config.lessons,
    hint: readBenchHint(ledger, label),
    against: readBenchAgainst(ledger, label),
    lessonsShown: readLessonsShown(ledger, label, config.set),
    repair: readBenchRepair(ledger, label),
    attempts: readAttempts(ledger, label, config.set),
  };
}

/** Labels of benchmark runs, oldest first. */
export function listBenchLabels(ledger: Ledger): string[] {
  const rows = ledger.db
    .prepare("SELECT run_id FROM runs WHERE run_id LIKE 'test-bench-%' ORDER BY started_utc, rowid")
    .all() as { run_id: string }[];
  return rows
    .map((r) => r.run_id.slice("test-bench-".length))
    .filter((label) => readBenchKind(ledger, label) !== REPAIR_KIND);
}

const fmt = (v: number | null, digits = 2): string => (v === null ? "n/a" : v.toFixed(digits));
const pct = (v: number | null): string => (v === null ? "n/a" : `${(v * 100).toFixed(1)}%`);
const points = (v: number | null): string => (v === null ? "n/a" : `${v.toFixed(1)} points`);

export function formatInterval(stats: BenchStats): string {
  return stats.interval === null ? "n/a" : `${stats.interval.low.toFixed(1)} to ${stats.interval.high.toFixed(1)}`;
}

const cell = (r: BenchPair["withResult"]): string => (r === null ? "missing" : r.kept ? "kept" : "not kept");
const reasons = (p: BenchPair): string =>
  [p.withResult?.reason, p.withoutResult?.reason].map((x) => x ?? "-").join(" / ");
const attemptsCell = (a: ArmAttempts | undefined): string =>
  [a?.with, a?.without].map((x) => (x === null || x === undefined ? "-" : String(x))).join(" / ");

export function formatRepair(rounds: number | null | undefined): string {
  if (rounds === null || rounds === undefined) return "n/a";
  return rounds === 0 ? "off" : `on (up to ${rounds} ${rounds === 1 ? "round" : "rounds"})`;
}

export function formatReport(report: CheckpointReport): string {
  const { stats, snapshot } = report;
  const hint = report.hint ?? null;
  const against = report.against ?? "baseline";
  const other = against === "baseline" ? against : `hint ${against}`;
  const names = hint === null ? { win: "memory", withArm: "with memory", withoutArm: "without memory" } : { win: `hint ${hint}`, withArm: `hint ${hint}`, withoutArm: other };
  const lines = [
    `# Benchmark: ${report.label}`,
    "",
    `Verdict: **${stats.verdict}**`,
    "",
    `Set: ${report.set}`,
    ...(hint === null ? [] : [`Compare: hint ${hint} (with) vs ${other} (without)`]),
    `Lessons: ${report.lessons ?? "n/a"}`,
    `Repair: ${formatRepair(report.repair)}`,
    "",
    `- n (counted pairs): ${stats.n}`,
    `- b (only ${hint === null ? "with" : names.withArm} kept): ${stats.b}`,
    `- c (only ${hint === null ? "without" : names.withoutArm} kept): ${stats.c}`,
    `- Effect: ${points(stats.effect)} (95% interval ${formatInterval(stats)})`,
    `- p (${names.win} helps, one-sided exact McNemar): ${fmt(stats.pHelps, 6)}`,
    `- p (${names.win} harms, one-sided exact McNemar): ${fmt(stats.pHarms, 6)}`,
    `- Kept rate ${names.withArm}: ${pct(stats.keptRateWith)}`,
    `- Kept rate ${names.withoutArm}: ${pct(stats.keptRateWithout)}`,
    `- Mean tokens, ${names.withArm} minus ${names.withoutArm}: ${fmt(stats.meanTokenDiff, 0)}`,
    `- Mean seconds, ${names.withArm} minus ${names.withoutArm}: ${fmt(stats.meanSecondsDiff, 1)}`,
    `- Memory snapshot: ${snapshot.rows ?? "n/a"} rows, hash ${snapshot.hash ?? "n/a"}`,
    "",
    `## Excluded pairs (${stats.excluded.length})`,
    "",
    ...(stats.excluded.length === 0 ? ["None."] : stats.excluded.map((e) => `- ${e.itemId}: ${e.reason}`)),
    "",
    "## Items",
    "",
    hint === null
      ? "| item | with | without | reasons (with / without) | lessons shown | attempts (with / without) |"
      : `| item | hint ${hint} | ${other} | reasons (hint ${hint} / ${other}) | lessons shown | attempts (hint ${hint} / ${other}) |`,
    "| --- | --- | --- | --- | --- | --- |",
    ...report.pairs.map(
      (p) =>
        `| ${p.itemId} | ${cell(p.withResult)} | ${cell(p.withoutResult)} | ${reasons(p)} | ${report.lessonsShown[p.itemId]?.length ?? 0} | ${attemptsCell(report.attempts?.[p.itemId])} |`,
    ),
    "",
  ];
  return lines.join("\n");
}

export function formatSummary(reports: CheckpointReport[]): string {
  const lines = [
    "# Benchmark summary",
    "",
    "| checkpoint | snapshot rows | kept with | kept without | effect | interval | verdict |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...reports.map(
      (r) =>
        `| ${r.label} | ${r.snapshot.rows ?? "n/a"} | ${pct(r.stats.keptRateWith)} | ${pct(r.stats.keptRateWithout)} | ${points(r.stats.effect)} | ${formatInterval(r.stats)} | ${r.stats.verdict} |`,
    ),
    "",
  ];
  return lines.join("\n");
}
