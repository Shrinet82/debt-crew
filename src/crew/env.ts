import type { MemoryIndex } from "../memory/retrieve.js";
import { join } from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";
import type { runTirion } from "../agents/tirion-runner.js";
import type { GithubClient } from "../clients/github.js";
import type { SonarClient } from "../clients/sonar.js";
import type { FileConfig } from "../config.js";

export type GithubApi = Pick<
  GithubClient,
  "findPullRequestsByHead" | "openPullRequest" | "ensureLabels" | "closePullRequest" | "deleteBranch"
>;

export type SonarApi = Pick<
  SonarClient,
  "searchIssues" | "pullRequestAnalysis" | "pullRequestGate" | "pullRequestNewIssues"
>;

export interface CrewEnv {
  config: FileConfig;
  repoRoot: string;
  dataDir: string;
  workDir: string;
  github: GithubApi;
  sonar: SonarApi;
  cloneUrl?: string;
  runTirion?: typeof runTirion;
  sleep?: (ms: number) => Promise<void>;
  nowMs?: () => number;
  retryWaitMs?: number;
  processEnv?: Record<string, string | undefined>;
  memoryIndex?: MemoryIndex;
  withMemory?: boolean;
  /** Hint a night's fixer prompts use; baseline when unset. */
  hint?: string;
  /** Hint compare bench: the with arm uses this hint, the without arm `againstHint`. */
  compareHint?: string;
  /** Hint of the without arm in a hint compare bench; baseline when unset. */
  againstHint?: string;
  agentModel?: ModelProvider;
  window?: { drainBy: Date | null; attemptCutoff: Date | null };
}

export const RETRY_WAIT_MS = 2 * 60 * 1000;
export const REJECTED_LABEL = "debt-crew-rejected";
export const BENCH_LABEL = "debt-crew-bench";

export const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

export const targetDir = (env: CrewEnv): string => join(env.workDir, "target");
export const worktreePath = (env: CrewEnv, itemId: string): string =>
  join(env.workDir, "worktrees", itemId);
export const branchName = (itemId: string): string => `debt-crew/${itemId}`;
