import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildInvocation,
  cleanKeepNodeModules,
  commitAll,
  diffStat,
  findTrailerCommit,
  headSha,
  isAncestor,
  lsRemoteBranch,
  parseNumstat,
  pushBranch,
  resetHard,
  worktreeAdd,
  worktreeRemove,
  TOKEN_ENV,
} from "../src/clients/git.js";

const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

describe("git client", () => {
  let root: string;
  let repo: string;
  let base: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "git-test-")));
    const origin = join(root, "origin.git");
    repo = join(root, "repo");
    mkdirSync(repo);
    sh(root, "init", "--bare", "-b", "main", origin);
    sh(repo, "init", "-b", "main");
    sh(repo, "config", "user.email", "t@example.com");
    sh(repo, "config", "user.name", "T");
    sh(repo, "remote", "add", "origin", origin);
    writeFileSync(join(repo, "a.txt"), "one\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-m", "init");
    base = sh(repo, "rev-parse", "HEAD");
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("adds a worktree twice and removes it", async () => {
    const wt = join(root, "wt");
    await worktreeAdd(repo, wt, base);
    expect(existsSync(join(wt, "a.txt"))).toBe(true);
    await worktreeAdd(repo, wt, base);
    await worktreeRemove(repo, wt);
    expect(existsSync(wt)).toBe(false);
    await worktreeRemove(repo, wt);
  });

  it("is a no-op when the worktree is at another commit", async () => {
    const wt = join(root, "wt");
    await worktreeAdd(repo, wt, base);
    writeFileSync(join(wt, "b.txt"), "x\n");
    await commitAll(wt, "second", {});
    await worktreeAdd(repo, wt, base);
    expect(await headSha(wt)).not.toBe(base);
  });

  it("resets and cleans but keeps node_modules", async () => {
    mkdirSync(join(repo, "node_modules"));
    writeFileSync(join(repo, "node_modules", "k"), "k");
    writeFileSync(join(repo, "junk.txt"), "j");
    writeFileSync(join(repo, "a.txt"), "changed\n");
    await resetHard(repo, base);
    await cleanKeepNodeModules(repo);
    expect(existsSync(join(repo, "junk.txt"))).toBe(false);
    expect(existsSync(join(repo, "node_modules", "k"))).toBe(true);
    expect(sh(repo, "status", "--porcelain", "--untracked-files=no")).toBe("");
  });

  it("commits with trailers and finds the trailer commit", async () => {
    writeFileSync(join(repo, "a.txt"), "one\ntwo\n");
    const sha = await commitAll(repo, "fix", { "Debt-Crew-Item": "i1", "Debt-Crew-Attempt": "2" });
    expect(sha).toBe(await headSha(repo));
    expect(await findTrailerCommit(repo, "i1", 2)).toBe(sha);
    expect(await findTrailerCommit(repo, "i1", 3)).toBeNull();
    expect(await findTrailerCommit(repo, "i2", 2)).toBeNull();
    expect(await findTrailerCommit(repo, "i1", 1)).toBeNull();
    writeFileSync(join(repo, "c.txt"), "c\n");
    await commitAll(repo, "no trailers", {});
    expect(await findTrailerCommit(repo, "i1", 2)).toBeNull();
  });

  it("computes diffStat", async () => {
    writeFileSync(join(repo, "a.txt"), "one\ntwo\nthree\n");
    writeFileSync(join(repo, "b.bin"), Buffer.from([0, 1, 2, 0]));
    await commitAll(repo, "m", {});
    const stat = await diffStat(repo, base);
    expect(stat.files.sort()).toEqual(["a.txt", "b.bin"]);
    expect(stat.linesChanged).toBe(2);
    expect(parseNumstat("1\t2\tx\n\n")).toEqual({ files: ["x"], linesChanged: 3 });
  });

  it("checks ancestry", async () => {
    writeFileSync(join(repo, "a.txt"), "z\n");
    const next = await commitAll(repo, "n", {});
    expect(await isAncestor(repo, base, next)).toBe(true);
    expect(await isAncestor(repo, next, base)).toBe(false);
    await expect(isAncestor(repo, "nope", next)).rejects.toThrow();
  });

  it("pushes crew branches only", async () => {
    expect(await lsRemoteBranch(repo, "debt-crew/x")).toBeNull();
    writeFileSync(join(repo, "a.txt"), "p\n");
    const sha = await commitAll(repo, "p", {});
    await pushBranch(repo, "debt-crew/x");
    expect(await lsRemoteBranch(repo, "debt-crew/x")).toBe(sha);
    await expect(pushBranch(repo, "main")).rejects.toThrow(/Refusing/);
    await expect(pushBranch(repo, "debt-crew/")).rejects.toThrow(/Refusing/);
    expect(await lsRemoteBranch(repo, "main")).toBeNull();
  });

  it("builds network invocations with the token only in the environment", () => {
    const token = "fake-token-" + "abc123";
    const net = buildInvocation(["fetch", "origin"], token, {});
    expect(net.args.slice(0, 4)).toEqual([
      "-c",
      "credential.helper=",
      "-c",
      expect.stringMatching(/^credential\.helper=!f\(\)/),
    ]);
    expect(net.args.slice(4)).toEqual(["fetch", "origin"]);
    expect(net.args.some((a) => a.includes(token))).toBe(false);
    expect(net.env[TOKEN_ENV]).toBe(token);
    expect(net.env.GIT_TERMINAL_PROMPT).toBe("0");
    expect(net.env.GIT_CONFIG_NOSYSTEM).toBe("1");
  });

  it("leaves local invocations untouched", () => {
    const local = buildInvocation(["status"], undefined, {});
    expect(local.args).toEqual(["status"]);
    expect(local.env[TOKEN_ENV]).toBeUndefined();
  });

  it("redacts the token from network errors", async () => {
    const token = "fake-token-" + "abc123";
    sh(repo, "remote", "set-url", "origin", join(root, `missing-${token}.git`));
    const err = await lsRemoteBranch(repo, "debt-crew/x", { token }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain(token);
    expect((err as Error).message).toContain("[redacted]");
  });

  it("surfaces git failures", async () => {
    await expect(resetHard(repo, "deadbeef")).rejects.toThrow(/git reset/);
  });
});
