import { configSchema, formatIssues, type FileConfig } from "../config.js";
import type { Prompter } from "./prompts.js";

export interface Answers {
  repo: string;
  defaultBranch: string;
  installCmd: string;
  buildCmd: string;
  testCmd: string;
  lintCmd: string;
  sonarOrg: string;
  sonarProject: string;
  windowStart: string;
  drainBy: string;
  runsPerNight: number;
  tirionBin: string;
  tirionProfile: string;
  tirionModel: string;
  agentModel: string;
  chatModel: string;
  crewRepo: string;
  mention: string;
}

export const DEFAULT_ANSWERS = {
  defaultBranch: "main",
  installCmd: "npm ci --ignore-scripts",
  buildCmd: "npm run build",
  testCmd: "npm test",
  lintCmd: "npm run lint",
  windowStart: "23:30",
  drainBy: "06:25",
  runsPerNight: 15,
  tirionProfile: "default",
  agentModel: "bedrock:amazon.nova-lite-v1:0",
  chatModel: "bedrock:amazon.nova-pro-v1:0",
} as const;

const REPO_RE = /^[^/\s]+\/[^/\s]+$/;
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const LOGIN_RE = /^[A-Za-z0-9-]{1,39}$/;

export const isRepo = (v: string): boolean => REPO_RE.test(v);
export const isHhmm = (v: string): boolean => HHMM_RE.test(v);
export const isLogin = (v: string): boolean => LOGIN_RE.test(v);
export const isPositiveInt = (v: string): boolean => /^[1-9]\d*$/.test(v);
export const isAbsolutePath = (v: string): boolean => v.startsWith("/");
export const nonEmpty = (v: string): boolean => v.trim().length > 0;

/** Parses `owner/name` out of a git remote URL (https or ssh), or undefined. */
export function repoFromRemote(url: string): string | undefined {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? `${m[1]}/${m[2]}` : undefined;
}

/** Parses `HH:MM-HH:MM`. */
export function parseWindow(text: string): { start: string; drainBy: string } | undefined {
  const m = /^(\d\d:\d\d)-(\d\d:\d\d)$/.exec(text.trim());
  if (!m || !isHhmm(m[1] as string) || !isHhmm(m[2] as string)) return undefined;
  return { start: m[1] as string, drainBy: m[2] as string };
}

/** The defaults a question flow starts from: the existing config where there is one. */
export function defaultsFrom(
  existing: FileConfig | undefined,
  hints: { crewRepo?: string; tirionBin?: string } = {},
): Partial<Answers> {
  const crewRepo = existing?.notify?.githubIssue?.repo ?? hints.crewRepo;
  const owner = crewRepo?.split("/")[0];
  return {
    repo: existing?.target.repo,
    defaultBranch: existing?.target.defaultBranch ?? DEFAULT_ANSWERS.defaultBranch,
    installCmd: existing?.target.installCmd ?? DEFAULT_ANSWERS.installCmd,
    buildCmd: existing?.target.buildCmd ?? DEFAULT_ANSWERS.buildCmd,
    testCmd: existing?.target.testCmd ?? DEFAULT_ANSWERS.testCmd,
    lintCmd: existing?.target.lintCmd ?? DEFAULT_ANSWERS.lintCmd,
    sonarOrg: existing?.sonar.org,
    sonarProject: existing?.sonar.targetProjectKey,
    windowStart: existing?.window.start ?? DEFAULT_ANSWERS.windowStart,
    drainBy: existing?.window.drainBy ?? DEFAULT_ANSWERS.drainBy,
    runsPerNight: existing?.tirion.runsPerNight ?? DEFAULT_ANSWERS.runsPerNight,
    tirionBin: existing?.tirion.bin ?? hints.tirionBin,
    tirionProfile: existing?.tirion.profile ?? DEFAULT_ANSWERS.tirionProfile,
    tirionModel: existing?.tirion.model,
    agentModel: existing?.models.agent ?? DEFAULT_ANSWERS.agentModel,
    chatModel: existing?.models.chat ?? DEFAULT_ANSWERS.chatModel,
    crewRepo,
    mention: existing?.notify?.githubIssue?.mention ?? owner,
  };
}

const MAX_TRIES = 5;

async function askValid(
  p: Prompter,
  say: (t: string) => void,
  label: string,
  fallback: string | undefined,
  valid: (v: string) => boolean,
  rule: string,
): Promise<string> {
  for (let i = 0; i < MAX_TRIES; i++) {
    const v = await p.ask(label, fallback);
    if (valid(v)) return v;
    say(`  ${rule}`);
  }
  throw new Error(`${label}: no valid answer given (${rule})`);
}

/** Step 2: asks every question, validating each answer. */
export async function askQuestions(
  p: Prompter,
  defaults: Partial<Answers>,
  say: (text: string) => void,
  /** Replaces defaults that depend on the target repo, once it is known. */
  forRepo?: (repo: string) => Promise<Partial<Answers>>,
): Promise<Answers> {
  let current = defaults;
  const q = (label: string, key: keyof Answers, valid: (v: string) => boolean, rule: string): Promise<string> =>
    askValid(p, say, label, current[key] === undefined ? undefined : String(current[key]), valid, rule);
  const repo = await q("Target repo (owner/name)", "repo", isRepo, "must look like owner/name");
  if (forRepo) current = { ...current, ...(await forRepo(repo)) };
  const defaultBranch = await q("Default branch", "defaultBranch", nonEmpty, "cannot be empty");
  const installCmd = await q("Install command", "installCmd", nonEmpty, "cannot be empty");
  const buildCmd = await q("Build command", "buildCmd", nonEmpty, "cannot be empty");
  const testCmd = await q("Test command", "testCmd", nonEmpty, "cannot be empty");
  const lintCmd = await q("Lint command", "lintCmd", nonEmpty, "cannot be empty");
  const sonarOrg = await q("Sonar organization", "sonarOrg", nonEmpty, "cannot be empty");
  const sonarProject = await q("Sonar project key", "sonarProject", nonEmpty, "cannot be empty");
  const windowStart = await q("Night window start (HH:MM)", "windowStart", isHhmm, "must be HH:MM");
  const drainBy = await q("Drain by (HH:MM)", "drainBy", isHhmm, "must be HH:MM");
  const runs = await q("Fixer runs per night", "runsPerNight", isPositiveInt, "must be a positive whole number");
  const tirionBin = await q("Tirion binary (absolute path)", "tirionBin", isAbsolutePath, "must be an absolute path");
  const tirionProfile = await q("Tirion profile", "tirionProfile", nonEmpty, "cannot be empty");
  const tirionModel = await q("Tirion model", "tirionModel", nonEmpty, "cannot be empty");
  const agentModel = await q("Agent model", "agentModel", nonEmpty, "cannot be empty");
  const chatModel = await q("Chat model", "chatModel", nonEmpty, "cannot be empty");
  const crewRepo = await q("Crew repo for the night report (owner/name)", "crewRepo", isRepo, "must look like owner/name");
  const mention = await q("GitHub username to @mention in the night report", "mention", isLogin, "must be a GitHub login");
  return {
    repo,
    defaultBranch,
    installCmd,
    buildCmd,
    testCmd,
    lintCmd,
    sonarOrg,
    sonarProject,
    windowStart,
    drainBy,
    runsPerNight: Number(runs),
    tirionBin,
    tirionProfile,
    tirionModel,
    agentModel,
    chatModel,
    crewRepo,
    mention,
  };
}

/** Builds the config object from answers, keeping fields the wizard does not ask about. */
export function buildConfig(answers: Answers, existingRaw?: Record<string, unknown>): Record<string, unknown> {
  const base = existingRaw ?? {};
  const section = (key: string): Record<string, unknown> => {
    const v = base[key];
    return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  };
  const notify = section("notify");
  const issue = (notify.githubIssue ?? {}) as Record<string, unknown>;
  return {
    ...base,
    workDir: typeof base.workDir === "string" ? base.workDir : "~/.debt-crew-work",
    target: {
      ...section("target"),
      repo: answers.repo,
      defaultBranch: answers.defaultBranch,
      installCmd: answers.installCmd,
      buildCmd: answers.buildCmd,
      testCmd: answers.testCmd,
      lintCmd: answers.lintCmd,
    },
    sonar: { ...section("sonar"), org: answers.sonarOrg, targetProjectKey: answers.sonarProject },
    window: { start: answers.windowStart, drainBy: answers.drainBy },
    tirion: {
      ...section("tirion"),
      bin: answers.tirionBin,
      profile: answers.tirionProfile,
      model: answers.tirionModel,
      runsPerNight: answers.runsPerNight,
    },
    models: { ...section("models"), agent: answers.agentModel, chat: answers.chatModel },
    notify: {
      ...notify,
      githubIssue: { ...issue, repo: answers.crewRepo, mention: answers.mention, label: "night-report" },
    },
  };
}

export type ConfigCheck = { ok: true; config: FileConfig; text: string } | { ok: false; problems: string[] };

/** Validates with `configSchema`; the text is what gets written. */
export function validateConfig(raw: unknown): ConfigCheck {
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, problems: formatIssues(parsed.error.issues) };
  return { ok: true, config: parsed.data, text: `${JSON.stringify(parsed.data, null, 2)}\n` };
}
