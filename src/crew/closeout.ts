import { lsRemoteBranch, worktreeRemove } from "../clients/git.js";
import { getItem, listOutcomes, recordEvent, setItemStatus, type Ledger } from "../ledger/db.js";
import { KEEP } from "../reasons.js";
import { branchName, REJECTED_LABEL, targetDir, worktreePath, type CrewEnv } from "./env.js";
import { runStep } from "./step.js";

export const CLOSEOUT_ATTEMPT = 0;

export async function closeout(
  ledger: Ledger,
  env: CrewEnv,
  itemId: string,
  currentRunId?: string,
): Promise<void> {
  const item = getItem(ledger, itemId);
  if (!item) throw new Error(`unknown item ${itemId}`);
  const runId = currentRunId ?? item.runId;
  await runStep(
    ledger,
    { itemId, attempt: CLOSEOUT_ATTEMPT, step: "closeout", runId },
    async () => {
      const outcomes = listOutcomes(ledger, itemId);
      const last = outcomes[outcomes.length - 1];
      const kept = last?.verdict === KEEP;
      const target = targetDir(env);
      const branch = branchName(itemId);
      if (!kept) {
        const prs = await env.github.findPullRequestsByHead(branch);
        for (const pr of prs) {
          if (!pr.labels.includes(REJECTED_LABEL)) {
            await env.github.ensureLabels(pr.number, [REJECTED_LABEL]);
          }
          if (pr.state === "open") await env.github.closePullRequest(pr.number);
        }
        if ((await lsRemoteBranch(target, branch, { token: (env.processEnv ?? process.env).GITHUB_TOKEN ?? "" })) !== null) {
          await env.github.deleteBranch(branch);
        }
      }
      await worktreeRemove(target, worktreePath(env, itemId));
      const status = kept ? "kept" : "rejected";
      setItemStatus(ledger, itemId, status);
      recordEvent(ledger, { runId, type: "closeout", itemId, detail: status });
      return { result: { status } };
    },
  );
}
