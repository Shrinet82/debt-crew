import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { z } from "zod";

export const EXIT_CONFIG = 78;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "must be HH:MM");
const str = z.string().min(1);

export const MAX_REPAIR_ROUNDS = 2;

export const IMPROVE_DEFAULTS = { enabled: false, testItems: 16, maxMinutes: 150, maxLaunches: 40 } as const;

export const configSchema = z.object({
  workDir: z.string().default("~/.debt-crew-work"),
  target: z.object({
    repo: z.string().regex(/^[^/\s]+\/[^/\s]+$/, "must be owner/name"),
    defaultBranch: str.default("main"),
    installCmd: str,
    buildCmd: str,
    testCmd: str,
    lintCmd: str,
  }),
  sonar: z.object({
    org: str,
    targetProjectKey: str,
    pollSeconds: z.number().int().positive().default(30),
    timeoutMinutes: z.number().int().positive().default(20),
  }),
  window: z
    .object({
      start: hhmm.default("23:30"),
      drainBy: hhmm.default("06:25"),
      minutesBetweenItems: z.number().min(0).max(60).optional(),
    })
    .default({ start: "23:30", drainBy: "06:25" }),
  tirion: z.object({
    bin: z.string().refine((p) => isAbsolute(p), "must be an absolute path"),
    profile: str,
    model: str,
    allowTools: z.array(z.string()).default([]),
    denyTools: z.array(z.string()).default([]),
    runsPerNight: z.number().int().positive().default(15),
    timeoutSeconds: z.number().int().positive().default(900),
    reasoningEffort: z.enum(["low", "medium", "high", "xhigh"]).default("high"),
  }),
  limits: z
    .object({
      maxFiles: z.number().int().positive().default(3),
      maxLines: z.number().int().positive().default(80),
      maxIssuesPerItem: z.number().int().positive().default(5),
    })
    .default({ maxFiles: 3, maxLines: 80, maxIssuesPerItem: 5 }),
  filters: z
    .object({
      types: z.array(z.string()).default(["CODE_SMELL", "BUG"]),
      severities: z.array(z.string()).default(["MINOR", "MAJOR", "CRITICAL"]),
      excludeGlobs: z.array(z.string()).default([]),
    })
    .default({
      types: ["CODE_SMELL", "BUG"],
      severities: ["MINOR", "MAJOR", "CRITICAL"],
      excludeGlobs: [],
    }),
  models: z
    .object({
      agent: str.default("bedrock:amazon.nova-lite-v1:0"),
      prices: z
        .object({
          inputPerMillion: z.number().nonnegative().default(0.06),
          outputPerMillion: z.number().nonnegative().default(0.24),
        })
        .default({ inputPerMillion: 0.06, outputPerMillion: 0.24 }),
      /** The dashboard chat's model; `agent` when absent. */
      chat: str.optional(),
      /** The prices of `chat`; `prices` when absent. */
      chatPrices: z
        .object({ inputPerMillion: z.number().nonnegative(), outputPerMillion: z.number().nonnegative() })
        .optional(),
    })
    .default({
      agent: "bedrock:amazon.nova-lite-v1:0",
      prices: { inputPerMillion: 0.06, outputPerMillion: 0.24 },
    }),
  memory: z
    .object({ lessons: z.enum(["off", "promoted", "candidate"]).default("promoted") })
    .default({ lessons: "promoted" }),
  checks: z
    .object({ useDocker: z.boolean().default(false) })
    .default({ useDocker: false }),
  repair: z
    .object({
      maxRounds: z.number().int().min(0).max(MAX_REPAIR_ROUNDS).default(1),
      /** Absent means true:  repair runs only while a repair adaptation is adopted; `maxRounds` stays the ceiling. */
      requireAdoption: z.boolean().optional(),
    })
    .default({ maxRounds: 1 }),
  /** The self-improvement cycle; absent means disabled. */
  improve: z
    .object({
      enabled: z.boolean().default(IMPROVE_DEFAULTS.enabled),
      testItems: z.number().int().positive().default(IMPROVE_DEFAULTS.testItems),
      maxMinutes: z.number().int().positive().default(IMPROVE_DEFAULTS.maxMinutes),
      maxLaunches: z.number().int().positive().default(IMPROVE_DEFAULTS.maxLaunches),
    })
    .optional(),
  notify: z
    .object({
      githubIssue: z
        .object({
          repo: z.string().regex(/^[^/\s]+\/[^/\s]+$/, "must be owner/name"),
          mention: z.string().regex(/^[A-Za-z0-9-]{1,39}$/, "must be a GitHub login"),
          label: str.default("night-report"),
        })
        .optional(),
    })
    .optional(),
});

export type FileConfig = z.infer<typeof configSchema>;

export interface Secrets {
  githubToken: string;
  sonarToken: string;
  awsProfile: string;
  discordWebhookUrl?: string;
}

export type Config = FileConfig & { env: Secrets; fakes: boolean };

export type Env = Record<string, string | undefined>;

export function expandHome(p: string, home: string | undefined): string {
  if (p === "~" || p.startsWith("~/")) {
    if (!home) throw new ConfigError("workDir: uses ~ but HOME is not set");
    return home + p.slice(1);
  }
  return p;
}

export function missingEnv(env: Env): string[] {
  if (env.DEBT_CREW_FAKES === "1") return [];
  return ["GITHUB_TOKEN", "SONAR_TOKEN", "AWS_PROFILE"].filter((k) => !env[k]);
}

export function formatIssues(issues: z.core.$ZodIssue[]): string[] {
  return issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
}

export function loadConfig(path: string, env: Env): Config {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new ConfigError(
      `cannot read config ${path}: ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  const problems: string[] = [];
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) problems.push(...formatIssues(parsed.error.issues));
  for (const k of missingEnv(env)) problems.push(`${k}: required environment variable is missing`);

  if (!parsed.success) throw new ConfigError(`Invalid configuration:\n${problems.join("\n")}`);
  if (problems.length > 0) throw new ConfigError(`Invalid configuration:\n${problems.join("\n")}`);

  const data = parsed.data;
  data.workDir = expandHome(data.workDir, env.HOME);
  return {
    ...data,
    fakes: env.DEBT_CREW_FAKES === "1",
    env: {
      githubToken: env.GITHUB_TOKEN ?? "",
      sonarToken: env.SONAR_TOKEN ?? "",
      awsProfile: env.AWS_PROFILE ?? "",
      discordWebhookUrl: env.DISCORD_WEBHOOK_URL || undefined,
    },
  };
}
