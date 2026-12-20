import { execFile } from "node:child_process";
import { GIT_BIN } from "../system-bins.js";
import { existsSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { redact } from "./http.js";

export const TRAILER_ITEM = "Debt-Crew-Item";
export const TRAILER_ATTEMPT = "Debt-Crew-Attempt";
export const BRANCH_PREFIX = "debt-crew/";

interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface NetworkOptions {
  token?: string;
}

export const TOKEN_ENV = "DEBT_CREW_GIT_TOKEN";
const TOKEN_HELPER = `!f() { test "$1" = get || exit 0; echo username=x-access-token; echo "password=$${TOKEN_ENV}"; }; f`;

export function buildInvocation(
  args: string[],
  token?: string,
  baseEnv: Record<string, string | undefined> = process.env,
): { args: string[]; env: Record<string, string | undefined> } {
  const env: Record<string, string | undefined> = { ...baseEnv, GIT_TERMINAL_PROMPT: "0" };
  if (token === undefined) return { args, env };
  env.GIT_CONFIG_NOSYSTEM = "1";
  env[TOKEN_ENV] = token;
  return {
    args: ["-c", "credential.helper=", "-c", `credential.helper=${TOKEN_HELPER}`, ...args],
    env,
  };
}

function run(cwd: string, args: string[], token?: string): Promise<GitResult> {
  const inv = buildInvocation(args, token);
  return new Promise((resolvePromise) => {
    execFile(GIT_BIN, inv.args, { cwd, env: inv.env, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      resolvePromise({ code, stdout: String(stdout), stderr: err && typeof err.code !== "number" ? err.message : String(stderr) });
    });
  });
}

async function git(cwd: string, args: string[], token?: string): Promise<string> {
  const res = await run(cwd, args, token);
  if (res.code !== 0) {
    const secrets = token ? [token] : [];
    throw new Error(redact(`git ${args.join(" ")} failed (${res.code}): ${res.stderr.trim()}`, secrets));
  }
  return res.stdout;
}

function canonical(path: string): string {
  const abs = resolve(path);
  return existsSync(abs) ? realpathSync(abs) : abs;
}

async function isWorktree(repoDir: string, path: string): Promise<boolean> {
  const out = await git(repoDir, ["worktree", "list", "--porcelain"]);
  const want = canonical(path);
  return out
    .split("\n")
    .filter((l) => l.startsWith("worktree "))
    .some((l) => canonical(l.slice("worktree ".length)) === want);
}

export async function worktreeAdd(repoDir: string, path: string, sha: string): Promise<void> {
  if (await isWorktree(repoDir, path)) return;
  await git(repoDir, ["worktree", "add", "--detach", resolve(path), sha]);
}

/** True when `sha` names a commit the repository has. */
export async function commitExists(repoDir: string, sha: string): Promise<boolean> {
  return (await run(repoDir, ["cat-file", "-e", `${sha}^{commit}`])).code === 0;
}

export async function worktreeRemove(repoDir: string, path: string): Promise<void> {
  if (await isWorktree(repoDir, path)) {
    await git(repoDir, ["worktree", "remove", "--force", resolve(path)]);
  }
  await git(repoDir, ["worktree", "prune"]);
}

export async function resetHard(dir: string, sha: string): Promise<void> {
  await git(dir, ["reset", "--hard", sha]);
}

export async function cleanKeepNodeModules(dir: string): Promise<void> {
  await git(dir, ["clean", "-fdx", "-e", "node_modules"]);
}

export async function headSha(dir: string): Promise<string> {
  return (await git(dir, ["rev-parse", "HEAD"])).trim();
}

export function hasTrailers(message: string, itemId: string, attempt: number): boolean {
  const lines = message.split("\n").map((l) => l.trim());
  return lines.includes(`${TRAILER_ITEM}: ${itemId}`) && lines.includes(`${TRAILER_ATTEMPT}: ${attempt}`);
}

export async function findTrailerCommit(dir: string, itemId: string, attempt: number): Promise<string | null> {
  const message = await git(dir, ["log", "-1", "--format=%B", "HEAD"]);
  return hasTrailers(message, itemId, attempt) ? headSha(dir) : null;
}

export async function commitAll(dir: string, message: string, trailers: Record<string, string>): Promise<string> {
  const block = Object.entries(trailers)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
  await git(dir, ["add", "-A"]);
  const args = ["commit", "-m", message];
  if (block) args.push("-m", block);
  await git(dir, args);
  return headSha(dir);
}

export function parseNumstat(out: string): { files: string[]; linesChanged: number } {
  const files: string[] = [];
  let linesChanged = 0;
  for (const line of out.split("\n")) {
    if (!line) continue;
    const [added, removed, ...rest] = line.split("\t");
    files.push(rest.join("\t"));
    linesChanged += (Number(added) || 0) + (Number(removed) || 0);
  }
  return { files, linesChanged };
}

export async function diffStat(dir: string, fromSha: string): Promise<{ files: string[]; linesChanged: number }> {
  return parseNumstat(await git(dir, ["diff", "--numstat", "--no-renames", fromSha, "HEAD"]));
}

export async function diffText(dir: string, fromSha: string, toSha: string): Promise<string> {
  return git(dir, ["diff", "--no-renames", fromSha, toSha]);
}

export async function showFileAt(dir: string, sha: string, file: string): Promise<string> {
  return git(dir, ["show", `${sha}:${file}`]);
}

export async function lsRemoteBranch(dir: string, branch: string, opts: NetworkOptions = {}): Promise<string | null> {
  const out = await git(dir, ["ls-remote", "origin", `refs/heads/${branch}`], opts.token ?? "");
  const sha = out.trim().split(/\s+/)[0];
  return sha ? sha : null;
}

export async function isAncestor(dir: string, a: string, b: string): Promise<boolean> {
  const res = await run(dir, ["merge-base", "--is-ancestor", a, b]);
  if (res.code === 0) return true;
  if (res.code === 1) return false;
  throw new Error(`git merge-base failed (${res.code}): ${res.stderr.trim()}`);
}

export async function pushBranch(dir: string, branch: string, opts: NetworkOptions = {}): Promise<void> {
  if (!branch.startsWith(BRANCH_PREFIX) || branch.length === BRANCH_PREFIX.length) {
    throw new Error(`Refusing to push branch not under ${BRANCH_PREFIX}: ${branch}`);
  }
  await git(dir, ["push", "origin", `HEAD:refs/heads/${branch}`], opts.token ?? "");
}

export async function statusPorcelain(dir: string): Promise<string> {
  return git(dir, ["status", "--porcelain"]);
}

export async function cloneRepo(url: string, dir: string, opts: NetworkOptions = {}): Promise<void> {
  const target = resolve(dir);
  await git(dirname(target), ["clone", url, target], opts.token ?? "");
}

export async function fetchOrigin(dir: string, opts: NetworkOptions = {}): Promise<void> {
  await git(dir, ["fetch", "origin"], opts.token ?? "");
}
