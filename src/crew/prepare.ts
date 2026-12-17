import { existsSync, mkdirSync } from "node:fs";
import { cloneRepo, fetchOrigin, headSha, resetHard } from "../clients/git.js";
import { listEvents, recordEvent, type Ledger } from "../ledger/db.js";
import { asRecord, asString } from "./pure.js";
import { runShell } from "./shell.js";
import { targetDir, type CrewEnv } from "./env.js";

export const DEPS_INSTALLED = "deps_installed";

export async function prepare(ledger: Ledger, env: CrewEnv, runId: string): Promise<string> {
  const done = listEvents(ledger, runId).find((e) => e.type === DEPS_INSTALLED);
  const known = done ? asString(asRecord(done.detail).base_sha) : null;
  if (known) return known;

  const target = targetDir(env);
  const pe = env.processEnv ?? process.env;
  const token = pe.GITHUB_TOKEN ?? "";
  const { repo, defaultBranch, installCmd } = env.config.target;
  if (!existsSync(target)) {
    mkdirSync(env.workDir, { recursive: true });
    await cloneRepo(env.cloneUrl ?? `https://github.com/${repo}.git`, target, { token });
  }
  await fetchOrigin(target, { token });
  await resetHard(target, `origin/${defaultBranch}`);
  const install = await runShell(installCmd, target, {
    PATH: pe.PATH ?? "/usr/bin:/bin",
    HOME: pe.HOME ?? "/tmp",
  });
  if (install.exitCode !== 0) {
    throw new Error(`install failed (${install.exitCode}): ${install.output.slice(-1000)}`);
  }
  const baseSha = await headSha(target);
  recordEvent(ledger, { runId, type: DEPS_INSTALLED, detail: { base_sha: baseSha } });
  return baseSha;
}
