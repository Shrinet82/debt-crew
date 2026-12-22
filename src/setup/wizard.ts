import { EXIT_CONFIG, configSchema, type FileConfig } from "../config.js";
import { checkPackageManager, packageManagerNeeded, printChecks, type CheckResult, type Exec } from "./checks.js";
import { detectedLine, lookupTarget, resolveTarget, savedTarget, type ResolvedTarget, type TargetFlags } from "./detect.js";
import type { LiveContext } from "./doctor.js";
import { runSteps, type StepsDeps } from "./finish.js";
import type { Output } from "./output.js";
import type { Prompter } from "./prompts.js";
import {
  askQuestions,
  buildConfig,
  defaultsFrom,
  isAbsolutePath,
  isHhmm,
  isLogin,
  isPositiveInt,
  isRepo,
  parseWindow,
  repoFromRemote,
  validateConfig,
  DEFAULT_ANSWERS,
  type Answers,
} from "./questions.js";
import {
  collectSecrets,
  DEFAULT_AWS_REGION,
  liveFailed,
  type ProfileRegion,
  parseEnv,
  redactAll,
  validateLive,
  type EnvValues,
  type LiveDeps,
} from "./secrets.js";
import { diffConfig, isEmptyDiff, writeFiles, type WriteFs } from "./write.js";

export interface SetupFlags extends TargetFlags {
  yes?: boolean;
  repo?: string;
  sonarOrg?: string;
  sonarProject?: string;
  window?: string;
  runs?: string;
  tirionBin?: string;
  tirionModel?: string;
  tirionProfile?: string;
  crewRepo?: string;
  mention?: string;
  noSystemd?: boolean;
  skipDryRun?: boolean;
  awsRegion?: string;
}

export interface WizardDeps {
  exec: Exec;
  prompter: () => Prompter;
  live: LiveDeps;
  fs: WriteFs;
  repoRoot: string;
  configPath: string;
  configDir: string;
  envPath: string;
  gitignorePath: string;
  now: () => Date;
  profileRegion?: ProfileRegion;
  steps?: StepsDeps;
}

export interface WizardIo {
  out: Output;
  env: Record<string, string | undefined>;
}

async function readJson(fs: WriteFs, path: string): Promise<Record<string, unknown> | undefined> {
  const text = await fs.readText(path);
  if (text === undefined) return undefined;
  try {
    const v: unknown = JSON.parse(text);
    return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

async function detectHints(deps: WizardDeps, flags: SetupFlags): Promise<{ crewRepo?: string; tirionBin?: string }> {
  const hints: { crewRepo?: string; tirionBin?: string } = {};
  try {
    const r = await deps.exec("git", ["-C", deps.repoRoot, "remote", "get-url", "origin"]);
    if (r.code === 0) hints.crewRepo = repoFromRemote(r.stdout);
  } catch {
    // no git remote: the crew repo is asked for
  }
  if (flags.tirionBin) {
    hints.tirionBin = flags.tirionBin;
    return hints;
  }
  try {
    const r = await deps.exec("which", ["tirion"]);
    const found = r.stdout.trim().split("\n")[0] ?? "";
    if (r.code === 0 && isAbsolutePath(found)) hints.tirionBin = found;
  } catch {
    // not on PATH: the path is asked for
  }
  return hints;
}

/** Looks the target repo up and settles its branch and commands, saying what was detected and what is missing. */
async function targetDefaults(
  deps: WizardDeps,
  out: Output,
  repo: string,
  from: { existing: FileConfig | undefined; flags: SetupFlags; token: string | undefined },
): Promise<ResolvedTarget> {
  const saved = savedTarget(from.existing, repo);
  out.checking("reading the target repo");
  const detected = await lookupTarget(deps.live.fetch, repo, {
    token: from.token,
    branch: from.flags.branch ?? saved?.defaultBranch,
    timeoutMs: deps.live.timeoutMs,
  });
  const line = detectedLine(detected);
  if (line) out.text(`  ${line}`);
  const resolved = resolveTarget(detected, saved, from.flags);
  for (const s of resolved.missingScripts) {
    out.line("fail", `package.json in ${repo} has no "${s}" script`, `add it to the repo, or give the command (--${s}-cmd)`);
  }
  return resolved;
}

/** The answers a `--yes` run can build, and the names of what is missing. */
export function answersFromFlags(
  flags: SetupFlags,
  defaults: Partial<Answers>,
): { answers?: Answers; missing: string[] } {
  const missing: string[] = [];
  const need = (label: string, value: string | undefined, valid: (v: string) => boolean = (v) => v !== ""): string => {
    if (value === undefined || value === "") {
      missing.push(`${label} (missing)`);
      return "";
    }
    if (!valid(value)) {
      missing.push(`${label} (invalid)`);
      return "";
    }
    return value;
  };
  const win = flags.window === undefined ? undefined : parseWindow(flags.window);
  if (flags.window !== undefined && win === undefined) missing.push("--window (use HH:MM-HH:MM)");
  const windowStart = win?.start ?? defaults.windowStart ?? DEFAULT_ANSWERS.windowStart;
  const drainBy = win?.drainBy ?? defaults.drainBy ?? DEFAULT_ANSWERS.drainBy;
  if (!isHhmm(windowStart) || !isHhmm(drainBy)) missing.push("night window (HH:MM)");
  const runsText = flags.runs ?? String(defaults.runsPerNight ?? DEFAULT_ANSWERS.runsPerNight);
  const repo = need("--repo", flags.repo ?? defaults.repo, isRepo);
  const sonarOrg = need("--sonar-org", flags.sonarOrg ?? defaults.sonarOrg);
  const sonarProject = need("--sonar-project", flags.sonarProject ?? defaults.sonarProject);
  const tirionBin = need("--tirion-bin", flags.tirionBin ?? defaults.tirionBin, isAbsolutePath);
  const tirionModel = need("--tirion-model", flags.tirionModel ?? defaults.tirionModel);
  const crewRepo = need("--crew-repo", flags.crewRepo ?? defaults.crewRepo, isRepo);
  const mention = need("--mention", flags.mention ?? defaults.mention ?? crewRepo.split("/")[0], isLogin);
  if (!isPositiveInt(runsText)) missing.push("--runs (positive whole number)");
  if (missing.length > 0) return { missing };
  return {
    missing,
    answers: {
      repo,
      defaultBranch: flags.branch ?? defaults.defaultBranch ?? DEFAULT_ANSWERS.defaultBranch,
      installCmd: flags.installCmd ?? defaults.installCmd ?? DEFAULT_ANSWERS.installCmd,
      buildCmd: flags.buildCmd ?? defaults.buildCmd ?? DEFAULT_ANSWERS.buildCmd,
      testCmd: flags.testCmd ?? defaults.testCmd ?? DEFAULT_ANSWERS.testCmd,
      lintCmd: flags.lintCmd ?? defaults.lintCmd ?? DEFAULT_ANSWERS.lintCmd,
      sonarOrg,
      sonarProject,
      windowStart,
      drainBy,
      runsPerNight: Number(runsText),
      tirionBin,
      tirionProfile: flags.tirionProfile ?? defaults.tirionProfile ?? DEFAULT_ANSWERS.tirionProfile,
      tirionModel,
      agentModel: defaults.agentModel ?? DEFAULT_ANSWERS.agentModel,
      chatModel: defaults.chatModel ?? DEFAULT_ANSWERS.chatModel,
      crewRepo,
      mention,
    },
  };
}

/** Secrets for `--yes`: the environment first, then the saved `.env`. */
export function secretsFromEnv(
  env: Record<string, string | undefined>,
  saved: EnvValues,
  region: { flag?: string; profile?: string } = {},
): {
  values: EnvValues;
  missing: string[];
} {
  const values: EnvValues = {};
  for (const k of [
    "GITHUB_TOKEN",
    "SONAR_TOKEN",
    "AWS_PROFILE",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_REGION",
    "DISCORD_WEBHOOK_URL",
  ]) {
    const v = env[k] || saved[k];
    if (v) values[k] = v;
  }
  values.AWS_REGION ??= region.flag || region.profile || DEFAULT_AWS_REGION;
  const missing = ["GITHUB_TOKEN", "SONAR_TOKEN"].filter((k) => !values[k]);
  const keys = ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_REGION"];
  if (!values.AWS_PROFILE && !keys.every((k) => values[k])) {
    missing.push("AWS_PROFILE (or AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_REGION)");
  }
  return { values, missing };
}

function reportMissing(out: Output, missing: readonly string[]): number {
  out.line("fail", "missing required values:");
  for (const m of missing) out.text(`      - ${m}`);
  return EXIT_CONFIG;
}

/** Steps 2 to 4. Returns the process exit code. */
export async function runWizard(deps: WizardDeps, io: WizardIo, flags: SetupFlags): Promise<number> {
  const { out } = io;
  const yes = flags.yes === true;
  const prompter = yes ? undefined : deps.prompter();
  let secretsSeen: EnvValues = {};
  try {
    out.header(2, 8, "Questions");
    const existingRaw = await readJson(deps.fs, deps.configPath);
    const existingParsed = existingRaw ? configSchema.safeParse(existingRaw) : undefined;
    const existing: FileConfig | undefined = existingParsed?.success ? existingParsed.data : undefined;
    if (existing) out.text("  Using your saved config as the defaults.");
    const defaults = defaultsFrom(existing, await detectHints(deps, flags));
    const savedText = await deps.fs.readText(deps.envPath);
    const saved = parseEnv(savedText ?? "");
    secretsSeen = saved;
    const from = { existing, flags, token: io.env.GITHUB_TOKEN || saved.GITHUB_TOKEN };
    let answers: Answers;
    if (prompter) {
      answers = await askQuestions(prompter, defaults, out.text, async (repo) => (await targetDefaults(deps, out, repo, from)).values);
    } else {
      const repo = flags.repo ?? defaults.repo;
      const target = repo && isRepo(repo) ? await targetDefaults(deps, out, repo, from) : undefined;
      if (target && target.missingScripts.length > 0) return EXIT_CONFIG;
      const r = answersFromFlags(flags, { ...defaults, ...target?.values });
      if (!r.answers) return reportMissing(out, r.missing);
      answers = r.answers;
      out.line("ok", "answers taken from flags and saved config");
    }
    const config = validateConfig(buildConfig(answers, existingRaw));
    if (!config.ok) {
      out.line("fail", `config is not valid: ${config.problems.join("; ")}`, "correct the answer and run setup again");
      return yes ? EXIT_CONFIG : 1;
    }
    const manager = packageManagerNeeded(answers.installCmd);
    if (manager) {
      const check = await checkPackageManager(deps.exec, manager);
      if (check.status !== "ok") {
        printChecks(out, [check]);
        return 1;
      }
    }

    out.header(3, 8, "Secrets");
    let values: EnvValues;
    if (prompter) {
      values = await collectSecrets(prompter, saved, out.text, deps.profileRegion);
    } else {
      const profile = io.env.AWS_PROFILE || saved.AWS_PROFILE;
      const fromProfile = profile && deps.profileRegion ? await deps.profileRegion(profile) : undefined;
      const s = secretsFromEnv(io.env, saved, { flag: flags.awsRegion, profile: fromProfile });
      if (s.missing.length > 0) return reportMissing(out, s.missing);
      values = s.values;
    }
    secretsSeen = { ...saved, ...values };
    out.checking("checking secrets live");
    const live = await validateLive(deps.live, values, {
      repo: answers.repo,
      crewRepo: answers.crewRepo,
      sonarOrg: answers.sonarOrg,
      sonarProject: answers.sonarProject,
      agentModel: answers.agentModel,
    });
    printChecks(out, live);
    if (liveFailed(live)) {
      out.text("\nNo .env was written. Fix the failed checks above, then run setup again.");
      return 1;
    }

    out.header(4, 8, "Write files");
    let writeConfig = true;
    if (existingRaw) {
      const diff = diffConfig(existingRaw, JSON.parse(config.text) as unknown);
      if (isEmptyDiff(diff)) {
        writeConfig = false;
        out.line("ok", "config unchanged");
      } else {
        out.text(`  config changes: ${diff.added.length} added, ${diff.changed.length} changed, ${diff.removed.length} removed`);
        for (const l of diff.added) out.text(`    + ${l}`);
        for (const l of diff.changed) out.text(`    ~ ${l}`);
        for (const l of diff.removed) out.text(`    - ${l}`);
        writeConfig = prompter ? await prompter.confirm(`Overwrite ${deps.configPath}?`, true) : true;
      }
    }
    const written = await writeFiles(
      deps.fs,
      {
        configPath: deps.configPath,
        configDir: deps.configDir,
        envPath: deps.envPath,
        gitignorePath: deps.gitignorePath,
      },
      { configText: config.text, envValues: values },
      { writeConfig, now: deps.now() },
    );
    if (!written.ok) {
      out.line("fail", written.reason);
      return 1;
    }
    if (written.configWritten) out.line("ok", `config written to ${deps.configPath}`);
    else out.line("warn", "config left as it was");
    if (written.backup) out.line("ok", `previous .env saved as ${written.backup}`);
    out.line("ok", `.env written to ${deps.envPath} (mode 0600)`);
    if (!deps.steps) {
      out.text("\nsteps 5 to 8 not built yet");
      return 0;
    }
    return await runSteps(deps.steps, {
      out,
      prompter,
      env: io.env,
      repoRoot: deps.repoRoot,
      configPath: deps.configPath,
      config: config.config,
      values,
      skipDryRun: flags.skipDryRun === true,
      noSystemd: flags.noSystemd === true,
      now: deps.now(),
    });
  } catch (e) {
    out.line("fail", redactAll(e instanceof Error ? e.message : String(e), secretsSeen), "run setup again");
    return 1;
  } finally {
    prompter?.close();
  }
}

/** The `doctor --live` hook: reads the saved config and `.env`, then validates live. */
export function makeLiveValidator(
  deps: Pick<WizardDeps, "fs" | "envPath"> & { live: LiveDeps },
): (ctx: LiveContext) => Promise<CheckResult[]> {
  return async (ctx) => {
    const raw = await readJson(deps.fs, ctx.configPath);
    const parsed = raw ? configSchema.safeParse(raw) : undefined;
    if (!parsed?.success) {
      return [
        {
          id: "live",
          label: "live checks",
          status: "fail",
          detail: "skipped: the config is missing or invalid",
          hint: "run: npm run setup",
          required: true,
        },
      ];
    }
    const values = parseEnv((await deps.fs.readText(deps.envPath)) ?? "");
    const cfg = parsed.data;
    try {
      return await validateLive(deps.live, values, {
        repo: cfg.target.repo,
        crewRepo: cfg.notify?.githubIssue?.repo,
        sonarOrg: cfg.sonar.org,
        sonarProject: cfg.sonar.targetProjectKey,
        agentModel: cfg.models.agent,
      });
    } catch (e) {
      return [
        {
          id: "live",
          label: "live checks",
          status: "fail",
          detail: redactAll(e instanceof Error ? e.message : String(e), values).slice(0, 200),
          required: true,
        },
      ];
    }
  };
}
