import { execFileSync } from "node:child_process";
import type { ModelProvider } from "@future-agi/omega-core";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { PullRequestInfo } from "../../src/clients/github.js";
import type { SonarIssue } from "../../src/clients/sonar.js";
import type { CrewEnv, GithubApi, SonarApi } from "../../src/crew/env.js";
import { closeLedger, openLedger, type Ledger } from "../../src/ledger/db.js";
import { runNight } from "../../src/night.js";
import { itemId } from "../../src/scouts/debt.js";

const here = dirname(fileURLToPath(import.meta.url));
export const FAKE_TIRION = resolve(here, "fake-tirion-edit.sh");

export const RULE = "javascript:S1";
export const FILE = "src/a.js";
export const ITEM_ID = itemId(RULE, FILE);
export const BRANCH = `debt-crew/${ITEM_ID}`;

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export const originalIssue: SonarIssue = {
  key: "K1",
  rule: RULE,
  severity: "MAJOR",
  type: "CODE_SMELL",
  component: `proj:${FILE}`,
  file: FILE,
  line: 5,
  message: "Fix this",
};

export interface HarnessOptions {
  testCmd?: string;
  prIssues?: SonarIssue[];
  neverAnalysed?: boolean;
  divergeRemote?: boolean;
  tirionBin?: string;
  runsPerNight?: number;
  buildCmd?: string;
  /** repair.maxRounds in the config; left out of the config when not given. */
  repairRounds?: number;
}

export interface Harness {
  root: string;
  repoRoot: string;
  workDir: string;
  remote: string;
  prs: PullRequestInfo[];
  calls: string[];
  github: GithubApi;
  sonar: SonarApi;
  run(extra?: string[]): Promise<number>;
  withLedger<T>(fn: (ledger: Ledger) => T): T;
  withLedgerAsync<T>(fn: (ledger: Ledger) => Promise<T>): Promise<T>;
  remoteBranchSha(branch: string): string | null;
  crew: Partial<CrewEnv>;
  configPath: string;
  env: Record<string, string>;
}

export function makeHarness(options: HarnessOptions = {}): Harness {
  const root = mkdtempSync(join(tmpdir(), "dc-crew-"));
  const remote = join(root, "remote.git");
  const seed = join(root, "seed");
  const repoRoot = join(root, "repo");
  const workDir = join(root, "work");
  mkdirSync(repoRoot, { recursive: true });
  git(root, "init", "--bare", "-b", "main", remote);
  git(root, "clone", remote, seed);
  mkdirSync(join(seed, "src"), { recursive: true });
  const body = Array.from({ length: 12 }, (_, i) => `const v${i + 1} = ${i + 1};`).join("\n");
  writeFileSync(join(seed, FILE), `${body}\n`);
  git(seed, "checkout", "-b", "main");
  git(seed, "add", "-A");
  git(seed, "commit", "-m", "seed");
  git(seed, "push", "origin", "main");
  if (options.divergeRemote) {
    git(seed, "checkout", "-b", BRANCH);
    writeFileSync(join(seed, "other.txt"), "other\n");
    git(seed, "add", "-A");
    git(seed, "commit", "-m", "someone else");
    git(seed, "push", "origin", BRANCH);
  }

  const configPath = join(root, "config.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      workDir,
      target: {
        repo: "o/r",
        defaultBranch: "main",
        installCmd: "true",
        buildCmd: options.buildCmd ?? "true",
        testCmd: options.testCmd ?? "true",
        lintCmd: "true",
      },
      sonar: { org: "o", targetProjectKey: "proj", pollSeconds: 30, timeoutMinutes: 20 },
      tirion: {
        bin: options.tirionBin ?? FAKE_TIRION,
        profile: "p",
        model: "m",
        runsPerNight: options.runsPerNight ?? 15,
        timeoutSeconds: 60,
      },
      repair: { ...(options.repairRounds === undefined ? {} : { maxRounds: options.repairRounds }), requireAdoption: false },
    }),
  );

  const prs: PullRequestInfo[] = [];
  const calls: string[] = [];
  const remoteBranchSha = (branch: string): string | null => {
    try {
      return git(remote, "rev-parse", `refs/heads/${branch}`).trim();
    } catch {
      return null;
    }
  };
  const github: GithubApi = {
    async findPullRequestsByHead(branch) {
      return prs.filter((p) => p.head === branch);
    },
    async openPullRequest(args) {
      calls.push("open");
      prs.push({ number: prs.length + 1, state: "open", merged: false, labels: [], head: args.head });
      return { number: prs.length, url: "" };
    },
    async ensureLabels(number, labels) {
      calls.push(`label:${labels.join(",")}`);
      const pr = prs.find((p) => p.number === number);
      for (const l of labels) if (pr && !pr.labels.includes(l)) pr.labels.push(l);
    },
    async closePullRequest(number) {
      calls.push("close");
      const pr = prs.find((p) => p.number === number);
      if (pr) pr.state = "closed";
    },
    async deleteBranch(branch) {
      calls.push("delete");
      git(remote, "update-ref", "-d", `refs/heads/${branch}`);
    },
  };
  const sonar: SonarApi = {
    async searchIssues() {
      return [originalIssue];
    },
    async pullRequestAnalysis() {
      const sha = remoteBranchSha(BRANCH);
      if (options.neverAnalysed || sha === null) return null;
      return { commitSha: sha, analysisDate: "", gateStatus: "OK" };
    },
    async pullRequestGate() {
      return "OK";
    },
    async pullRequestNewIssues() {
      return options.prIssues ?? [];
    },
  };

  let clock = Date.now();
  const crew: Partial<CrewEnv> = {
    cloneUrl: remote,
    agentModel: {
      id: "fake",
      supports: ["text"],
      async generate() {
        throw new Error("no model in tests");
      },
    } as unknown as ModelProvider,
    sleep: async (ms) => {
      clock += ms;
    },
    nowMs: () => clock,
    retryWaitMs: 0,
    processEnv: { PATH: process.env.PATH, HOME: root },
  };
  const env = { HOME: root, GITHUB_TOKEN: "t", SONAR_TOKEN: "t", AWS_PROFILE: "p" };

  return {
    root,
    repoRoot,
    workDir,
    remote,
    prs,
    calls,
    github,
    sonar,
    crew,
    configPath,
    env,
    remoteBranchSha,
    async run(extra = ["--max-items", "1"]) {
      const later = new Date((crew.nowMs as () => number)() + 6 * 3_600_000 + 330 * 60_000);
      const until = `${String(later.getUTCHours()).padStart(2, "0")}:${String(later.getUTCMinutes()).padStart(2, "0")}`;
      return runNight({
        argv: ["--config", configPath, "--run-id", "test-1", ...(extra.includes("--until") ? [] : ["--until", until]), ...extra],
        env,
        repoRoot,
        clients: { github, sonar },
        crew,
        listProcesses: async () => "",
        out: () => {},
      });
    },
    async withLedgerAsync(fn) {
      const ledger = openLedger(join(repoRoot, ".nightshift", "ledger.sqlite"));
      try {
        return await fn(ledger);
      } finally {
        closeLedger(ledger);
      }
    },
    withLedger(fn) {
      const ledger = openLedger(join(repoRoot, ".nightshift", "ledger.sqlite"));
      try {
        return fn(ledger);
      } finally {
        closeLedger(ledger);
      }
    },
  };
}

export function readCalls(file: string): number {
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).length : 0;
}

/** An `--until` time (IST HH:MM) six hours after the harness clock, so a test never depends on the wall clock. */
export function untilLater(nowMs: () => number): string {
  const later = new Date(nowMs() + 6 * 3_600_000 + 330 * 60_000);
  return `${String(later.getUTCHours()).padStart(2, "0")}:${String(later.getUTCMinutes()).padStart(2, "0")}`;
}
