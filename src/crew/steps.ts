import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { buildFixerPrompt, changedLines, type RetryInput, type SimilarExample } from "../agents/fixer-prompt.js";
import { resolveHint } from "../adapt/effective.js";
import { DEFAULT_HINT } from "../agents/hints.js";
import { runTirion, type TirionRun } from "../agents/tirion-runner.js";
import {
  cleanKeepNodeModules,
  commitAll,
  diffStat,
  diffText,
  findTrailerCommit,
  headSha,
  isAncestor,
  lsRemoteBranch,
  pushBranch,
  resetHard,
  statusPorcelain,
  TRAILER_ATTEMPT,
  TRAILER_ITEM,
  worktreeAdd,
} from "../clients/git.js";
import type { SonarIssue } from "../clients/sonar.js";
import { classifyTirion, type TirionAction } from "../classify-tirion.js";
import {
  claimItem,
  getItem,
  getFixerState,
  getLessonsByIds,
  getMemoryOutcome,
  getStep,
  listSteps,
  recordEvent,
  reserveFixerRun,
  setItemStatus,
  stopFixer,
  type Json,
} from "../ledger/db.js";
import { checkPausedRules } from "../memory/pause.js";
import { ruleRecord } from "../memory/record.js";
import { parseOutcomeId, type RetrievedExample } from "../memory/retrieve.js";
import { CONTEXT_MAX_CHARS } from "../memory/detail.js";
import { failureEvidence } from "../memory/evidence.js";
import { runMemoryStep, type StoredMemory } from "../memory/stored.js";
import type { ReasonCode } from "../reasons.js";
import { decideVerdict, type Checks } from "../verdict.js";
import { isNotOk, type AttemptDeps, type StepContext } from "./attempt.js";
import { FIRST_ATTEMPT, previousFixSha } from "./repair.js";
import {
  BENCH_LABEL,
  branchName,
  defaultSleep,
  RETRY_WAIT_MS,
  targetDir,
  worktreePath,
  type CrewEnv,
} from "./env.js";
import {
  asNumber,
  asRecord,
  asString,
  asStringArray,
  buildPrBody,
  countTargetIssues,
  cut,
  deadlineOf,
  FAST_FAILURES_TO_STOP,
  isFastFailure,
  numberedExcerpt,
  outOfScopeFiles,
} from "./pure.js";
import { checkEnv, runShell, tail } from "./shell.js";
import { addedSuppressions } from "./suppressions.js";
import type { StepOutput } from "./step.js";

export class FixerMisconfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FixerMisconfiguredError";
  }
}

interface StoredIssue {
  key: string;
  rule: string;
  file: string;
  line: number | null;
  message: string;
}

const FIXER_STOPPED_TEXT =
  "The fixer failed twice in a row within a minute; it may have hit a usage limit or lost its sign-in.";

const fail = (reasonCode: string): StepOutput => ({ result: { ok: false, reasonCode } });

const MAX_STORED_NEW_ISSUES = 10;

function storedIssues(ctx: StepContext): StoredIssue[] {
  const raw = asRecord(ctx.prior("claimed")).issues;
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => {
    const r = asRecord(entry);
    return {
      key: asString(r.key) ?? "",
      rule: asString(r.rule) ?? "",
      file: asString(r.file) ?? "",
      line: asNumber(r.line),
      message: asString(r.message) ?? "",
    };
  });
}

function similarFrom(ctx: StepContext, raw: RetrievedExample[]): SimilarExample[] {
  const out: SimilarExample[] = [];
  for (const entry of raw) {
    const key = parseOutcomeId(String(entry.id));
    const row = key ? getMemoryOutcome(ctx.ledger, key.itemId, key.attempt) : undefined;
    if (!row) continue;
    out.push({
      rule: row.ruleKey ?? "unknown",
      file: row.file ?? "unknown",
      trust: entry.trust,
      reasonCode: row.reasonCode,
      diff: row.diff,
    });
  }
  return out;
}

function toSonarIssue(i: StoredIssue): SonarIssue {
  return { ...i, severity: "", type: "", component: i.file };
}

function ensureExcluded(repoDir: string, pattern: string): void {
  const file = join(repoDir, ".git", "info", "exclude");
  const current = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (current.split("\n").includes(pattern)) return;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${current === "" || current.endsWith("\n") ? "" : "\n"}${pattern}\n`);
}

function linkNodeModules(target: string, worktree: string): void {
  const source = join(target, "node_modules");
  const link = join(worktree, "node_modules");
  if (!existsSync(source)) return;
  try {
    lstatSync(link);
    return;
  } catch {
    symlinkSync(source, link);
  }
}

export function createRealDeps(env: CrewEnv): AttemptDeps {
  const cfg = env.config;
  const sleep = env.sleep ?? defaultSleep;
  const now = env.nowMs ?? Date.now;
  const tirion = env.runTirion ?? runTirion;
  const retryWaitMs = env.retryWaitMs ?? RETRY_WAIT_MS;
  const processEnv = env.processEnv ?? process.env;
  const target = targetDir(env);

  const itemOf = (ctx: StepContext) => {
    const row = getItem(ctx.ledger, ctx.itemId);
    if (!row) throw new Error(`unknown item ${ctx.itemId}`);
    return row;
  };
  const baseSha = (ctx: StepContext): string => {
    const sha = itemOf(ctx).baseSha;
    if (!sha) throw new Error(`item ${ctx.itemId} has no base_sha`);
    return sha;
  };
  /** Where an attempt's worktree starts: the base for the first, the previous fix commit for a repair. */
  const startSha = (ctx: StepContext): string => previousFixSha(ctx.ledger, ctx.itemId, ctx.attempt) ?? baseSha(ctx);

  async function cleanWorktree(worktree: string, sha: string): Promise<void> {
    await resetHard(worktree, sha);
    await cleanKeepNodeModules(worktree);
  }

  let fastFailures = 0;
  function trackLaunch(ctx: StepContext, run: TirionRun): void {
    fastFailures = isFastFailure(run.elapsedMs, run.result?.usage, run.result?.outcome?.status) ? fastFailures + 1 : 0;
    if (fastFailures < FAST_FAILURES_TO_STOP) return;
    const runId = ctx.runId ?? ctx.itemId;
    if (getFixerState(ctx.ledger, runId).stoppedReason !== null) return;
    stopFixer(ctx.ledger, runId, "circuit_breaker");
    recordEvent(ctx.ledger, {
      runId: ctx.runId,
      type: "needs_you",
      itemId: ctx.itemId,
      attempt: ctx.attempt,
      step: "fixed",
      detail: FIXER_STOPPED_TEXT,
    });
  }

  /** A repair reuses the memory step of the first attempt: same examples and lessons, no new retrieval. */
  function firstMemory(ctx: StepContext): StoredMemory | null {
    if (ctx.attempt <= FIRST_ATTEMPT) return null;
    const step = getStep(ctx.ledger, { itemId: ctx.itemId, attempt: FIRST_ATTEMPT, step: "memory" });
    return step?.status === "done" ? (step.result as unknown as StoredMemory) : null;
  }

  /** The failure of the previous attempt and the changed lines of its diff against the base. */
  async function retryInput(ctx: StepContext): Promise<RetryInput> {
    const previous = ctx.attempt - 1;
    const reasonCode =
      asString(asRecord(getStep(ctx.ledger, { itemId: ctx.itemId, attempt: previous, step: "verdict" })?.result).reason_code) ??
      "UNKNOWN";
    const failure = failureEvidence(listSteps(ctx.ledger, ctx.itemId, previous), reasonCode);
    const fixSha = previousFixSha(ctx.ledger, ctx.itemId, ctx.attempt);
    const diff = fixSha === null ? "" : await diffText(target, baseSha(ctx), fixSha);
    return { failure, previousDiff: changedLines(diff), reasonCode };
  }

  async function fixed(ctx: StepContext): Promise<StepOutput> {
    const row = itemOf(ctx);
    const worktree = worktreePath(env, ctx.itemId);
    const existing = await findTrailerCommit(worktree, ctx.itemId, ctx.attempt);
    if (existing) {
      return { result: { ok: true, sha: existing, summary: "" } };
    }
    const cutoff = env.window?.attemptCutoff ?? null;
    if (cutoff !== null && now() >= cutoff.getTime()) return fail("WINDOW_END");
    const fixerRunId = ctx.runId ?? ctx.itemId;
    const stepKey = { itemId: ctx.itemId, attempt: ctx.attempt, step: "fixed" };
    const reserve = (): boolean =>
      reserveFixerRun(ctx.ledger, fixerRunId, stepKey, cfg.tirion.runsPerNight);
    if (!reserve()) return fail("BUDGET_SPENT");
    const base = startSha(ctx);
    await cleanWorktree(worktree, base);

    const issues = storedIssues(ctx);
    const filePath = join(worktree, row.file);
    const content = existsSync(filePath) ? readFileSync(filePath, "utf8") : "";
    const stored = firstMemory(ctx) ?? await runMemoryStep(ctx, {
      memoryIndex: env.memoryIndex,
      withMemory: env.withMemory !== false && (env.compareHint !== undefined || row.benchArm !== "without"),
      ruleKey: row.ruleKey,
      file: row.file,
      issueMessages: issues.map((i) => i.message),
      context: cut(content, 3000),
      lessonContext: cut(
        numberedExcerpt(
          content,
          issues.map((i) => i.line),
        ),
        CONTEXT_MAX_CHARS,
      ),
      lessonsMode: cfg.memory.lessons,
    });
    const similar = similarFrom(ctx, stored.examples);
    const prompt = buildFixerPrompt({
      similar,
      lessons: getLessonsByIds(ctx.ledger, stored.lessonIds ?? []).map((l) => l.text),
      withMemory: stored.withMemory,
      guidance: resolveHint(
        ctx.ledger,
        env.compareHint === undefined ? env.hint : row.benchArm === "with" ? env.compareHint : (env.againstHint ?? DEFAULT_HINT),
      ).text,
      item: { rule: row.ruleKey, file: row.file },
      issues: issues.map(toSonarIssue),
      fileExcerpt: numberedExcerpt(content, issues.map((i) => i.line)),
      ruleName: row.ruleKey,
      limits: cfg.limits,
      ruleRecord: ruleRecord(ctx.ledger, row.ruleKey),
      ...(ctx.attempt > FIRST_ATTEMPT ? { retry: await retryInput(ctx) } : {}),
    });
    const promptFile = resolve(env.dataDir, "prompts", `${ctx.itemId}-${ctx.attempt}.md`);
    const resultFile = resolve(env.dataDir, "results", `${ctx.itemId}-${ctx.attempt}.json`);
    mkdirSync(dirname(promptFile), { recursive: true });
    mkdirSync(dirname(resultFile), { recursive: true });
    writeFileSync(promptFile, prompt);

    const runOnce = async (): Promise<{ run: TirionRun; action: TirionAction }> => {
      const run = await tirion({
        tirion: cfg.tirion,
        worktree,
        resultFile,
        promptFile,
        env: processEnv,
      });
      trackLaunch(ctx, run);
      recordEvent(ctx.ledger, {
        runId: ctx.runId,
        type: "model_usage",
        itemId: ctx.itemId,
        attempt: ctx.attempt,
        step: "fixed",
        detail: (run.result?.usage ?? null) as Json,
      });
      const hasDiff = (await statusPorcelain(worktree)).trim().length > 0;
      const action = classifyTirion({
        exitCode: run.exitCode,
        signal: run.signal,
        elapsedMs: run.elapsedMs,
        timeoutSeconds: cfg.tirion.timeoutSeconds,
        classification: run.result?.exit_classification ?? null,
        hasDiff,
      });
      return { run, action };
    };

    let { run, action } = await runOnce();
    if (action.kind === "retry_once") {
      await sleep(retryWaitMs);
      await cleanWorktree(worktree, base);
      if (!reserve()) return fail("BUDGET_SPENT");
      ({ run, action } = await runOnce());
      if (action.kind === "retry_once") action = { kind: "end", reasonCode: "TIRION_FAILED" };
    }
    if (action.kind === "misconfigured") {
      throw new FixerMisconfiguredError(`tirion exited with ${String(run.exitCode)}`);
    }
    if (action.kind === "end") return fail(action.reasonCode);

    const sha = await commitAll(worktree, `fix(${row.file}): ${row.ruleKey} (debt-crew)`, {
      [TRAILER_ITEM]: ctx.itemId,
      [TRAILER_ATTEMPT]: String(ctx.attempt),
    });
    recordEvent(ctx.ledger, {
      runId: ctx.runId,
      type: "handoff",
      itemId: ctx.itemId,
      attempt: ctx.attempt,
      detail: { from: "fixer", to: "gatekeeper" },
    });
    return { result: { ok: true, sha, summary: cut(String(run.result?.final_text ?? "")) } };
  }

  async function localChecks(ctx: StepContext): Promise<StepOutput> {
    const row = itemOf(ctx);
    const worktree = worktreePath(env, ctx.itemId);
    const exits: Record<"build" | "test" | "lint", number | null> = {
      build: null,
      test: null,
      lint: null,
    };
    const tails: Record<string, string> = {};
    const commands = [
      ["build", cfg.target.buildCmd],
      ["test", cfg.target.testCmd],
      ["lint", cfg.target.lintCmd],
    ] as const;
    for (const [name, command] of commands) {
      const res = await runShell(command, worktree, checkEnv());
      exits[name] = res.exitCode;
      tails[name] = tail(res.output);
      if (res.exitCode !== 0) break;
    }
    const stat = await diffStat(worktree, baseSha(ctx));
    const outOfScope = outOfScopeFiles(stat.files, row.file);
    const suppressions = addedSuppressions(await diffText(worktree, baseSha(ctx), "HEAD")).map((s) => ({ ...s }));
    const checks: Checks = {
      buildExit: exits.build,
      testExit: exits.test,
      lintExit: exits.lint,
      infraError: false,
      filesChanged: stat.files.length,
      linesChanged: stat.linesChanged,
      outOfScopeFiles: outOfScope,
      suppressionsAdded: suppressions.length,
      newSonarIssues: 0,
      gateStatus: "OK",
      targetIssuesPresent: 0,
    };
    const decision = decideVerdict(checks, cfg.limits);
    return {
      result: {
        ok: decision.verdict === "KEEP",
        reasonCode: decision.reasonCode,
        buildExit: exits.build,
        testExit: exits.test,
        lintExit: exits.lint,
        filesChanged: stat.files.length,
        linesChanged: stat.linesChanged,
        outOfScopeFiles: outOfScope,
        suppressions,
        output: tails,
      },
    };
  }

  async function pushed(ctx: StepContext): Promise<StepOutput> {
    const worktree = worktreePath(env, ctx.itemId);
    const branch = branchName(ctx.itemId);
    const head = await headSha(worktree);
    const token = processEnv.GITHUB_TOKEN ?? "";
    const remote = await lsRemoteBranch(worktree, branch, { token });
    if (remote === head) return { result: { ok: true, sha: head } };
    if (remote !== null) {
      const ancestor = await isAncestor(worktree, remote, head).catch(() => false);
      if (!ancestor) return fail("BRANCH_DIVERGED");
    }
    await pushBranch(worktree, branch, { token });
    return { result: { ok: true, sha: head } };
  }

  async function prOpened(ctx: StepContext): Promise<StepOutput> {
    const before = ctx.prior("pushed");
    if (isNotOk(before)) return fail(asString(asRecord(before).reasonCode) ?? "INFRA_FAIL");
    const row = itemOf(ctx);
    const branch = branchName(ctx.itemId);
    const found = await env.github.findPullRequestsByHead(branch);
    let number = (found.find((p) => p.state === "open") ?? found[0])?.number;
    if (number === undefined) {
      const issues = storedIssues(ctx);
      const opened = await env.github.openPullRequest({
        head: branch,
        base: cfg.target.defaultBranch,
        title: `fix(${row.file}): ${row.ruleKey} (debt-crew)`,
        body: buildPrBody({
          rule: row.ruleKey,
          file: row.file,
          issues,
          summary: asString(asRecord(ctx.prior("fixed")).summary) ?? "",
        }),
      });
      number = opened.number;
    }
    await env.github.ensureLabels(number, [row.benchOf === null ? "debt-crew" : BENCH_LABEL]);
    return { result: { ok: true, number } };
  }

  async function sonarChecked(ctx: StepContext): Promise<StepOutput> {
    const before = ctx.prior("pr_opened");
    if (isNotOk(before)) return fail(asString(asRecord(before).reasonCode) ?? "INFRA_FAIL");
    const number = asNumber(asRecord(before).number);
    const sha = asString(asRecord(ctx.prior("pushed")).sha);
    if (number === null || sha === null) return fail("INFRA_FAIL");
    const projectKey = cfg.sonar.targetProjectKey;
    const started = getStep(ctx.ledger, { ...ctx, step: "sonar_checked" })?.firstStartedUtc;
    const deadline = deadlineOf(
      started ? Date.parse(started) : now(),
      cfg.sonar.timeoutMinutes,
      env.window?.drainBy ?? null,
    );

    let analysed = false;
    for (;;) {
      const analysis = await env.sonar.pullRequestAnalysis(projectKey, number);
      if (analysis && analysis.commitSha === sha) {
        analysed = true;
        break;
      }
      if (now() >= deadline.at) break;
      await sleep(cfg.sonar.pollSeconds * 1000);
    }
    if (!analysed) {
      return {
        result: {
          ok: true,
          timedOut: true,
          windowEnd: deadline.windowEnd,
          newSonarIssues: null,
          gateStatus: null,
          targetIssuesPresent: null,
        },
      };
    }
    const gate = await env.sonar.pullRequestGate(projectKey, number);
    const found = await env.sonar.pullRequestNewIssues(projectKey, number);
    const originals = storedIssues(ctx);
    const target = countTargetIssues(originals, found);
    const fresh = found.filter((i) => countTargetIssues(originals, [i]) === 0);
    return {
      result: {
        ok: true,
        timedOut: false,
        newSonarIssues: found.length - target,
        newIssues: fresh.slice(0, MAX_STORED_NEW_ISSUES).map((i) => ({ rule: i.rule, message: i.message, line: i.line })),
        gateStatus: gate === "OK" ? "OK" : "ERROR",
        targetIssuesPresent: target,
      },
    };
  }

  function verdict(ctx: StepContext): StepOutput {
    for (const step of ["fixed", "local_checks", "pushed", "pr_opened", "sonar_checked"] as const) {
      const result = ctx.prior(step);
      if (isNotOk(result) || result === null) {
        const code = asString(asRecord(result).reasonCode) ?? "INFRA_FAIL";
        return { result: { verdict: "REJECT", reason_code: code } };
      }
    }
    const local = asRecord(ctx.prior("local_checks"));
    const sonar = asRecord(ctx.prior("sonar_checked"));
    if (sonar.windowEnd === true) return { result: { verdict: "REJECT", reason_code: "WINDOW_END" } };
    const gate = asString(sonar.gateStatus);
    const checks: Checks = {
      buildExit: asNumber(local.buildExit),
      testExit: asNumber(local.testExit),
      lintExit: asNumber(local.lintExit),
      infraError: false,
      filesChanged: asNumber(local.filesChanged) ?? 0,
      linesChanged: asNumber(local.linesChanged) ?? 0,
      outOfScopeFiles: asStringArray(local.outOfScopeFiles),
      suppressionsAdded: Array.isArray(local.suppressions) ? local.suppressions.length : 0,
      newSonarIssues: asNumber(sonar.newSonarIssues),
      gateStatus: gate === "OK" || gate === "ERROR" ? gate : null,
      targetIssuesPresent: asNumber(sonar.targetIssuesPresent),
    };
    const decision = decideVerdict(checks, cfg.limits);
    const code: ReasonCode | null = decision.reasonCode;
    return { result: { verdict: decision.verdict, reason_code: code } };
  }

  return {
    async claimed(ctx) {
      if (ctx.attempt > FIRST_ATTEMPT) {
        // A repair works on the issues the first attempt claimed.
        const first = getStep(ctx.ledger, { itemId: ctx.itemId, attempt: FIRST_ATTEMPT, step: "claimed" })?.result ?? null;
        if (first !== null && !isNotOk(first)) return { result: first };
      }
      const row = itemOf(ctx);
      const paused = checkPausedRules(ctx.ledger, ctx.runId ?? row.runId, new Date(now()));
      if (paused.some((p) => p.ruleKey === row.ruleKey)) {
        setItemStatus(ctx.ledger, row.id, "queued");
        return fail("RULE_PAUSED");
      }
      claimItem(ctx.ledger, row.id);
      recordEvent(ctx.ledger, {
        runId: ctx.runId,
        type: "handoff",
        itemId: ctx.itemId,
        attempt: ctx.attempt,
        detail: { from: "dispatcher", to: "fixer" },
      });
      const all = await env.sonar.searchIssues({
        projectKey: cfg.sonar.targetProjectKey,
        types: cfg.filters.types,
        severities: cfg.filters.severities,
      });
      const keys = new Set(row.issueKeys);
      const issues = all
        .filter((i) => keys.has(i.key))
        .map((i) => ({ key: i.key, rule: i.rule, file: i.file, line: i.line, message: i.message }));
      return { result: { ok: true, issues } };
    },
    async worktree(ctx) {
      const path = worktreePath(env, ctx.itemId);
      const sha = startSha(ctx);
      await worktreeAdd(target, path, sha);
      if (ctx.attempt > FIRST_ATTEMPT) await cleanWorktree(path, sha);
      ensureExcluded(target, "/node_modules");
      linkNodeModules(target, path);
      return { result: { ok: true, path, startSha: sha } };
    },
    fixed,
    local_checks: localChecks,
    pushed,
    pr_opened: prOpened,
    sonar_checked: sonarChecked,
    verdict: (ctx) => verdict(ctx),
  };
}
