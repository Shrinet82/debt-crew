import type { FileConfig } from "../config.js";
import { DEFAULT_ANSWERS, type Answers } from "./questions.js";
import { LIVE_TIMEOUT_MS, type LiveFetch } from "./secrets.js";

export type PackageManager = "npm" | "pnpm" | "yarn";

export const INSTALL_COMMANDS: Record<PackageManager, string> = {
  npm: DEFAULT_ANSWERS.installCmd,
  pnpm: "pnpm install --frozen-lockfile --ignore-scripts",
  yarn: "yarn install --frozen-lockfile --ignore-scripts",
};

/** What the target repo says about itself; a field is absent when it could not be read. */
export interface Detected {
  defaultBranch?: string;
  packageManager?: PackageManager;
  /** The names of the scripts in the root `package.json`. */
  scripts?: string[];
}

export type TargetValues = Pick<Answers, "defaultBranch" | "installCmd" | "buildCmd" | "testCmd" | "lintCmd">;

export interface TargetFlags {
  branch?: string;
  installCmd?: string;
  buildCmd?: string;
  testCmd?: string;
  lintCmd?: string;
}

export interface LookupOptions {
  token?: string;
  /** The branch whose root files are read, when already decided by a flag or the saved config. */
  branch?: string;
  timeoutMs?: number;
}

const GITHUB_API = "https://api.github.com";

async function getJson(fetch: LiveFetch, path: string, options: LookupOptions): Promise<unknown> {
  const headers: Record<string, string> = { Accept: "application/vnd.github+json" };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), options.timeoutMs ?? LIVE_TIMEOUT_MS);
  try {
    const r = await fetch(`${GITHUB_API}/repos/${path}`, { headers, signal: ctl.signal });
    return r.ok ? await r.json() : undefined;
  } catch {
    // detection is best effort: the defaults stay
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export function packageManagerOf(files: readonly string[]): PackageManager {
  if (files.includes("pnpm-lock.yaml")) return "pnpm";
  return files.includes("yarn.lock") ? "yarn" : "npm";
}

/** The script names of a contents API answer for `package.json`, or undefined when it cannot be read. */
export function scriptsOf(body: unknown): string[] | undefined {
  const content = (body as { content?: unknown } | undefined)?.content;
  if (typeof content !== "string") return undefined;
  try {
    const pkg = JSON.parse(Buffer.from(content, "base64").toString("utf8")) as { scripts?: object } | null;
    return pkg === null ? undefined : Object.keys(pkg.scripts ?? {});
  } catch {
    return undefined;
  }
}

/** Reads the default branch and the root files of the target repo from the GitHub API. */
export async function lookupTarget(fetch: LiveFetch, repo: string, options: LookupOptions = {}): Promise<Detected> {
  const found: Detected = {};
  const info = (await getJson(fetch, repo, options)) as { default_branch?: unknown } | undefined;
  if (typeof info?.default_branch === "string" && info.default_branch !== "") found.defaultBranch = info.default_branch;

  const branch = options.branch ?? found.defaultBranch;
  const ref = branch ? `?ref=${encodeURIComponent(branch)}` : "";
  const listing = await getJson(fetch, `${repo}/contents${ref}`, options);
  if (!Array.isArray(listing)) return found;
  const files = listing.map((f: { name?: unknown }) => String(f.name));
  found.packageManager = packageManagerOf(files);
  if (files.includes("package.json")) {
    const scripts = scriptsOf(await getJson(fetch, `${repo}/contents/package.json${ref}`, options));
    if (scripts) found.scripts = scripts;
  }
  return found;
}

/** The saved target settings, only when they are for this repo. */
export function savedTarget(existing: FileConfig | undefined, repo: string): FileConfig["target"] | undefined {
  return existing?.target.repo.toLowerCase() === repo.toLowerCase() ? existing.target : undefined;
}

export interface ResolvedTarget {
  values: Partial<TargetValues>;
  /** Scripts a default command needs that `package.json` does not have; that command is left unset. */
  missingScripts: ("build" | "lint")[];
}

/** Flags win, then the saved config for the same repo, then what was detected, then the defaults. */
export function resolveTarget(
  detected: Detected,
  saved: FileConfig["target"] | undefined,
  flags: TargetFlags,
): ResolvedTarget {
  const missingScripts: ResolvedTarget["missingScripts"] = [];
  const scripted = (script: "build" | "lint", chosen: string | undefined, fallback: string): string | undefined => {
    if (chosen !== undefined) return chosen;
    if (detected.scripts === undefined || detected.scripts.includes(script)) return fallback;
    missingScripts.push(script);
    return undefined;
  };
  const values: Partial<TargetValues> = {
    defaultBranch: flags.branch ?? saved?.defaultBranch ?? detected.defaultBranch ?? DEFAULT_ANSWERS.defaultBranch,
    installCmd: flags.installCmd ?? saved?.installCmd ?? INSTALL_COMMANDS[detected.packageManager ?? "npm"],
    buildCmd: scripted("build", flags.buildCmd ?? saved?.buildCmd, DEFAULT_ANSWERS.buildCmd),
    testCmd: flags.testCmd ?? saved?.testCmd ?? DEFAULT_ANSWERS.testCmd,
    lintCmd: scripted("lint", flags.lintCmd ?? saved?.lintCmd, DEFAULT_ANSWERS.lintCmd),
  };
  return { values, missingScripts };
}

export function detectedLine(d: Detected): string | undefined {
  const parts = [d.defaultBranch && `branch ${d.defaultBranch}`, d.packageManager].filter(Boolean);
  return parts.length > 0 ? `detected: ${parts.join(", ")}` : undefined;
}
