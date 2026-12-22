import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { crewNumber } from "../agents/hints.js";
import { benchRunId, runBench } from "../bench/bench.js";
import { buildCheckpoint } from "../bench/report.js";
import { headSha } from "../clients/git.js";
import { createSonarClient } from "../clients/sonar.js";
import { ConfigError, EXIT_CONFIG, IMPROVE_DEFAULTS, loadConfig, type Config } from "../config.js";
import {
  closedInRun,
  closeLedger,
  createRun,
  getAdaptation,
  getFixerState,
  getItem,
  insertSetItems,
  listAdaptations,
  listEvents,
  listTestCandidates,
  openLedger,
  recordEvent,
  type Json,
  type Ledger,
  type TestCandidate,
} from "../ledger/db.js";
import { formatRedactedLine } from "../log-line.js";
import { ALPHA, MIN_DISCORDANT, MIN_EFFECT, MIN_PAIRS } from "../memory/bench-stats.js";
import { createAgentModel } from "../models.js";
import { dataDirOf, type NightOptions } from "../night.js";
import { exportRun } from "../runlog.js";
import { copyIdsOf, cycleId, HINT_CHANGED, listCycles, verdictSentence, type Cycle, type CyclePlan } from "./cycles.js";
import { crewHintRow, effectiveHint, paramsOf, resolveHint } from "./effective.js";
import { decideAdaptation } from "./gate.js";
import { formatCycleReport } from "./improve-report.js";
import { createWriterAsk, formatWriteResult, writeGuidance, type AskWriter } from "./writer.js";

export interface ImproveOptions extends NightOptions {
  /** The writer's model call; the configured model when absent. */
  ask?: AskWriter;
}

type Settings = NonNullable<Config["improve"]>;

interface Context {
  options: ImproveOptions;
  configPath: string;
  config: Config;
  settings: Settings;
  ledger: Ledger;
  dataDir: string;
  nowMs: () => number;
  out: (t: string) => void;
}

const sha256 = (t: string): string => createHash("sha256").update(t).digest("hex");
const sameWork = (i: { ruleKey: string; file: string }): string => JSON.stringify([i.ruleKey, i.file]);

/** The newest crew version that was never tested and is not in use, or null. */
export function untestedCandidate(ledger: Ledger): string | null {
  const rows = listAdaptations(ledger).filter((a) => a.kind === "prompt_hint");
  const tested = new Set(rows.filter((a) => a.evidenceLabel !== null).map((a) => paramsOf(a).variant));
  const inUse = effectiveHint(ledger);
  const found = rows.find((a) => {
    const v = paramsOf(a).variant;
    return a.status === "candidate" && typeof v === "string" && crewNumber(v) !== null && !tested.has(v) && v !== inUse;
  });
  return found ? (paramsOf(found).variant as string) : null;
}

/** The items the named versions, and the versions they were based on, learned from. */
export function trainItemsOf(ledger: Ledger, names: readonly string[]): string[] {
  const queue = [...names];
  const seen = new Set<string>();
  const items = new Set<string>();
  for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
    if (seen.has(name)) continue;
    seen.add(name);
    const row = crewHintRow(ledger, name);
    if (!row) continue;
    const { trainItemIds, basedOn } = paramsOf(row);
    if (Array.isArray(trainItemIds)) for (const id of trainItemIds) if (typeof id === "string") items.add(id);
    if (typeof basedOn === "string") queue.push(basedOn);
  }
  return [...items];
}

export interface Train {
  ids: readonly string[];
  /** Rule and file of each train item, so a retry of one is not tested either. */
  work: ReadonlySet<string>;
  rules: ReadonlySet<string>;
}

/**
 * The test items: never a train item or the same rule and file as one, one per rule and file, rules of the
 * train items first, then in the given (most recent first) order.
 */
export function pickTestItems(candidates: readonly TestCandidate[], train: Train, count: number): string[] {
  const ids = new Set(train.ids);
  const taken = new Set(train.work);
  const rank = (c: TestCandidate): number => (train.rules.has(c.ruleKey) ? 0 : 1);
  const out: string[] = [];
  for (const c of [...candidates].sort((a, b) => rank(a) - rank(b))) {
    if (out.length >= count) break;
    if (ids.has(c.id) || taken.has(sameWork(c))) continue;
    taken.add(sameWork(c));
    out.push(c.id);
  }
  return out;
}

/** The test items among the finished issues Sonar still reports: a fixed and merged one has nothing to test. */
async function selectTestItems(ctx: Context, trainIds: readonly string[]): Promise<string[]> {
  const { config, ledger } = ctx;
  const sonar = ctx.options.clients?.sonar ?? createSonarClient({ token: config.env.sonarToken });
  const issues = await sonar.searchIssues({
    projectKey: config.sonar.targetProjectKey,
    types: config.filters.types,
    severities: config.filters.severities,
  });
  const open = new Set(issues.map((i) => i.key));
  const trained = trainIds.flatMap((id) => getItem(ledger, id) ?? []);
  return pickTestItems(
    listTestCandidates(ledger).filter((c) => c.issueKeys.some((k) => open.has(k))),
    { ids: trainIds, work: new Set(trained.map(sameWork)), rules: new Set(trained.map((i) => i.ruleKey)) },
    ctx.settings.testItems,
  );
}

interface Version {
  variant: string;
  text: string;
  reason: string;
  against: string;
  trainItemIds: string[];
}

async function buildPlan(ctx: Context, cycle: number, v: Version): Promise<CyclePlan> {
  const old = resolveHint(ctx.ledger, v.against);
  return {
    cycle,
    variant: v.variant,
    variantSha256: sha256(v.text),
    variantText: v.text,
    against: old.name,
    againstSha256: sha256(old.text),
    againstText: old.text,
    reason: v.reason,
    testItemIds: await selectTestItems(ctx, v.trainItemIds),
    trainItemIds: v.trainItemIds,
    rule: { MIN_PAIRS, MIN_DISCORDANT, MIN_EFFECT, ALPHA },
    fixerModel: ctx.config.tirion.model,
    repair: 0,
    lessons: "off",
    commit: await headSha(ctx.options.repoRoot).catch(() => "unknown"),
  };
}

function storedVersion(ledger: Ledger, variant: string): Version {
  const row = crewHintRow(ledger, variant);
  if (!row) throw new Error(`no stored text for ${variant}`);
  const against = effectiveHint(ledger);
  const { text } = resolveHint(ledger, variant);
  return { variant, text, reason: row.note ?? "", against, trainItemIds: trainItemsOf(ledger, [variant, against]) };
}

const note = (ctx: Context, cycle: number, type: string, detail: unknown): void =>
  recordEvent(ctx.ledger, { runId: cycleId(cycle), type, detail: detail as Json });

const writer = (ctx: Context, cycle: number, dryRun: boolean) =>
  writeGuidance(ctx.ledger, {
    ask: ctx.options.ask ?? createWriterAsk(createAgentModel(ctx.config, ctx.options.env)),
    modelId: ctx.config.models.agent,
    prices: ctx.config.models.prices,
    runId: cycleId(cycle),
    dryRun,
  });

/** Steps write and plan: true once the plan is recorded, false when the cycle was skipped. */
async function writeAndPlan(ctx: Context, cycle: number, written: string | null): Promise<boolean> {
  const { ledger } = ctx;
  let variant = untestedCandidate(ledger);
  if (variant === null) {
    const result = await writer(ctx, cycle, false);
    if (result.status !== "written") {
      const why = result.status === "rejected_by_checks" ? { checks: result.checks } : { found: result.found };
      note(ctx, cycle, "improve_skipped", { reason: result.status, ...why });
      return false;
    }
    variant = result.variant;
  }
  const version = storedVersion(ledger, variant);
  if (written !== variant) note(ctx, cycle, "improve_written", { variant, reason: version.reason });
  const plan = await buildPlan(ctx, cycle, version);
  if (plan.testItemIds.length < MIN_PAIRS) {
    note(ctx, cycle, "improve_skipped", { reason: "not_enough_test_items", count: plan.testItemIds.length });
    return false;
  }
  ledger.db.transaction(() => {
    insertSetItems(ledger, cycleId(cycle), plan.testItemIds);
    note(ctx, cycle, "improve_plan", plan);
  })();
  return true;
}

const hintChanged = (ledger: Ledger, plan: CyclePlan): boolean => {
  const now = resolveHint(ledger, effectiveHint(ledger));
  return now.name !== plan.against || sha256(now.text) !== plan.againstSha256;
};

const testedElsewhere = (ledger: Ledger, plan: CyclePlan): boolean =>
  listAdaptations(ledger).some(
    (a) =>
      a.kind === "prompt_hint" &&
      a.evidenceLabel !== null &&
      a.evidenceLabel !== cycleId(plan.cycle) &&
      paramsOf(a).variant === plan.variant,
  );

function testFinished(ledger: Ledger, plan: CyclePlan): boolean {
  const label = cycleId(plan.cycle);
  const closed = new Set(closedInRun(ledger, benchRunId(label)));
  return copyIdsOf(label, plan.testItemIds).every((id) => closed.has(id));
}

/** An `--until` far enough ahead that the run window does not end before the cycle's own limits. */
function testUntil(ctx: Context): string {
  const { tirion, sonar } = ctx.config;
  const attemptMinutes = Math.ceil((tirion.timeoutSeconds + 300) / 60) + sonar.timeoutMinutes;
  const minutes = Math.min(ctx.settings.maxMinutes + 3 * attemptMinutes, 23 * 60);
  return new Date(ctx.nowMs() + (minutes + 330) * 60_000).toISOString().slice(11, 16);
}

/** Step test: runs or resumes the hint compare bench. Returns its exit code and why it may have stopped early. */
async function runTest(ctx: Context, plan: CyclePlan): Promise<{ code: number; stopped: string }> {
  const label = cycleId(plan.cycle);
  const runId = benchRunId(label);
  const { ledger, settings, nowMs } = ctx;
  const startedMs = nowMs();
  const used = getFixerState(ledger, runId).runsUsed;
  let stopped = "window_end";
  const limitReached = (): string | null => {
    const state = getFixerState(ledger, runId);
    if (state.stoppedReason !== null) return "fixer_stopped";
    if (nowMs() - startedMs >= settings.maxMinutes * 60_000) return "time_limit";
    return state.runsUsed - used >= settings.maxLaunches ? "launch_limit" : null;
  };
  const argv = ["--config", ctx.configPath, "--label", label, "--set", label, "--compare", "hint", "--variant", plan.variant];
  const code = await runBench(
    { ...ctx.options, argv: [...argv, "--repair", "off", "--lessons", "off", "--until", testUntil(ctx)] },
    {
      mayStartPair: () => {
        const limit = limitReached();
        if (limit !== null) stopped = limit;
        return limit === null;
      },
    },
  );
  return { code, stopped };
}

/** Copies each finished pair's results into the cycle's own log, once. */
function recordPairs(ctx: Context, plan: CyclePlan): void {
  const label = cycleId(plan.cycle);
  const closed = new Set(closedInRun(ctx.ledger, benchRunId(label)));
  const done = new Set(
    listEvents(ctx.ledger, label)
      .filter((e) => e.type === "improve_pair")
      .map((e) => (e.detail as { itemId: string }).itemId),
  );
  for (const pair of buildCheckpoint(ctx.ledger, label).pairs) {
    if (done.has(pair.itemId) || !copyIdsOf(label, [pair.itemId]).every((id) => closed.has(id))) continue;
    const arm = (r: typeof pair.withResult) => (r === null ? null : { kept: r.kept, reason: r.reason });
    note(ctx, plan.cycle, "improve_pair", { itemId: pair.itemId, with: arm(pair.withResult), without: arm(pair.withoutResult) });
  }
}

/** Step decide: the existing rule, never applied once the hint in use has changed. */
function decide(ctx: Context, plan: CyclePlan): void {
  const { ledger } = ctx;
  const label = cycleId(plan.cycle);
  ledger.db
    .transaction(() => {
      if (getAdaptation(ledger, "prompt_hint", label) === null && hintChanged(ledger, plan)) {
        note(ctx, plan.cycle, "improve_incomplete", { reason: HINT_CHANGED });
        return;
      }
      const { adaptation, status } = decideAdaptation(ledger, "prompt_hint", label);
      if (!adaptation) throw new Error(`label ${label} has no hint test to decide`);
      const { b, c, n, pHelps, pHarms } = buildCheckpoint(ledger, label).stats;
      const { verdict, effect, ciLow, ciHigh } = adaptation;
      note(ctx, plan.cycle, "improve_decided", { status, verdict, effect, ciLow, ciHigh, b, c, p: pHelps, pHarms, n });
    })
    .immediate();
}

/** Steps test and decide for a planned cycle. Returns the exit code. */
async function testAndDecide(ctx: Context, plan: CyclePlan): Promise<number> {
  const { ledger } = ctx;
  // A decision recorded just before a crash is only written down, never repeated.
  if (getAdaptation(ledger, "prompt_hint", cycleId(plan.cycle)) === null) {
    if (testedElsewhere(ledger, plan)) {
      note(ctx, plan.cycle, "improve_skipped", { reason: "variant_already_tested" });
      return 0;
    }
    if (hintChanged(ledger, plan)) {
      note(ctx, plan.cycle, "improve_incomplete", { reason: HINT_CHANGED });
      return 0;
    }
    if (!testFinished(ledger, plan)) {
      const { code, stopped } = await runTest(ctx, plan);
      recordPairs(ctx, plan);
      if (code !== 0) {
        note(ctx, plan.cycle, "improve_incomplete", { reason: "test_failed" });
        return code;
      }
      if (!testFinished(ledger, plan)) {
        note(ctx, plan.cycle, "improve_incomplete", { reason: hintChanged(ledger, plan) ? HINT_CHANGED : stopped });
        return 0;
      }
    }
  }
  recordPairs(ctx, plan);
  decide(ctx, plan);
  return 0;
}

const cycleOf = (ledger: Ledger, n: number): Cycle | undefined => listCycles(ledger).find((c) => c.cycle === n);

/** The cycle an earlier invocation left open, and the number of the cycle to work on. */
function currentCycle(ledger: Ledger): { open: Cycle | undefined; n: number } {
  const cycles = listCycles(ledger);
  const open = cycles.find((c) => !c.closed);
  return { open, n: open?.cycle ?? Math.max(0, ...cycles.map((c) => c.cycle)) + 1 };
}

function exportCycle(ctx: Context, n: number): void {
  const dir = join(ctx.dataDir, "runs", cycleId(n));
  const { githubToken, sonarToken } = ctx.config.env;
  exportRun(ctx.ledger, cycleId(n), dir, [githubToken, sonarToken]);
  const cycle = cycleOf(ctx.ledger, n);
  if (!cycle) return;
  writeFileSync(join(dir, "improve-report.md"), formatCycleReport(ctx.ledger, cycle));
  ctx.out(`cycle ${n}: ${verdictSentence(cycle)}\n`);
}

/** One full cycle, or the rest of the cycle an earlier invocation left open. */
async function runCycle(ctx: Context): Promise<number> {
  const { ledger } = ctx;
  const { open, n } = currentCycle(ledger);
  createRun(ledger, cycleId(n), "test");
  if (!open) note(ctx, n, "improve_started", { cycle: n });
  try {
    let plan = open?.plan ?? null;
    if (plan === null) {
      if (!(await writeAndPlan(ctx, n, open?.variant ?? null))) return 0;
      plan = cycleOf(ledger, n)?.plan ?? null;
    }
    if (plan === null) throw new Error(`cycle ${n} has no plan`);
    return await testAndDecide(ctx, plan);
  } catch (e) {
    note(ctx, n, "improve_incomplete", { reason: "error" });
    ctx.out(`${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
    return 1;
  } finally {
    exportCycle(ctx, n);
  }
}

/** Step 1 with the writer's dry run, then the plan it would record. Stores and launches nothing. */
async function dryRun(ctx: Context): Promise<number> {
  const { ledger, out } = ctx;
  const { open, n } = currentCycle(ledger);
  let plan = open?.plan ?? null;
  if (plan === null) {
    const variant = untestedCandidate(ledger);
    let version: Version;
    if (variant === null) {
      const result = await writer(ctx, n, true);
      out(formatWriteResult(result));
      if (result.status !== "written") return 0;
      const against = effectiveHint(ledger);
      const trainItemIds = [...new Set([...result.trainItemIds, ...trainItemsOf(ledger, [against])])];
      version = { variant: result.variant, text: result.guidance, reason: result.reason, against, trainItemIds };
    } else {
      version = storedVersion(ledger, variant);
    }
    plan = await buildPlan(ctx, n, version);
  }
  const count = plan.testItemIds.length;
  if (count < MIN_PAIRS) out(`not enough test items: found ${count}, need at least ${MIN_PAIRS}\n`);
  out(`dry run, nothing stored or launched. Plan:\n${JSON.stringify(plan, null, 2)}\n`);
  return 0;
}

/** `npm run improve`. Exit 0 for any honest outcome, rejected and skipped included. */
export async function runImprove(options: ImproveOptions): Promise<number> {
  const out = options.out ?? ((t: string) => process.stdout.write(t));
  const { values } = parseArgs({
    args: options.argv,
    options: { config: { type: "string" }, "dry-run": { type: "boolean", default: false } },
  });
  const configPath = resolve(values.config ?? "debt-crew.config.json");
  let config: Config;
  try {
    config = loadConfig(configPath, options.env);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    out(`${e.message}\n`);
    return EXIT_CONFIG;
  }
  const settings = config.improve ?? IMPROVE_DEFAULTS;
  if (!settings.enabled && !values["dry-run"]) {
    out("self-improvement is disabled: set improve.enabled to true in the config\n");
    return 0;
  }
  const dataDir = dataDirOf(options.repoRoot, options.env);
  mkdirSync(dataDir, { recursive: true });
  const nowMs = options.crew?.nowMs ?? Date.now;
  const secrets = [config.env.githubToken, config.env.sonarToken];
  const ledger = openLedger(join(dataDir, "ledger.sqlite"), {
    now: () => new Date(nowMs()).toISOString(),
    onEvent: (e) => console.log(formatRedactedLine(e, secrets)),
  });
  const ctx: Context = { options, configPath, config, settings, ledger, dataDir, nowMs, out };
  try {
    return await (values["dry-run"] ? dryRun(ctx) : runCycle(ctx));
  } finally {
    closeLedger(ledger);
  }
}
