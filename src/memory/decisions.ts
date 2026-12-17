import type { GithubApi } from "../crew/env.js";
import { branchName } from "../crew/env.js";
import { listItemIds, recordEvent, type Ledger } from "../ledger/db.js";
import { KEEP } from "../reasons.js";
import { scrubError } from "./detail.js";

interface FinalOutcome {
  attempt: number;
  verdict: string;
  pr_number: number | null;
  human_decision: string | null;
}

function finalOutcome(ledger: Ledger, itemId: string): FinalOutcome | undefined {
  return ledger.db
    .prepare(
      "SELECT attempt, verdict, pr_number, human_decision FROM outcomes WHERE item_id = ? ORDER BY attempt DESC LIMIT 1",
    )
    .get(itemId) as FinalOutcome | undefined;
}

function applyDecision(
  ledger: Ledger,
  runId: string,
  itemId: string,
  outcome: FinalOutcome,
  decision: "merged" | "closed",
): boolean {
  const write = ledger.db.transaction((): boolean => {
    const res = ledger.db
      .prepare(
        `UPDATE outcomes SET human_decision = ?, decided_utc = ?
         WHERE item_id = ? AND attempt = ? AND human_decision IS NULL`,
      )
      .run(decision, ledger.now(), itemId, outcome.attempt);
    if (res.changes === 0) return false;
    recordEvent(ledger, {
      runId,
      type: "human_decision",
      itemId,
      attempt: outcome.attempt,
      detail: { decision, prNumber: outcome.pr_number },
    });
    return true;
  });
  return write();
}

/**
 * Imports the person's merge or close decision for kept pull requests. Returns how many were
 * recorded. A GitHub error is written as an event and ends the import without throwing.
 */
export async function importHumanDecisions(
  ledger: Ledger,
  github: Pick<GithubApi, "findPullRequestsByHead">,
  runId: string,
): Promise<number> {
  let recorded = 0;
  for (const itemId of listItemIds(ledger)) {
    const outcome = finalOutcome(ledger, itemId);
    if (!outcome || outcome.verdict !== KEEP || outcome.pr_number === null || outcome.human_decision !== null) {
      continue;
    }
    try {
      const prs = await github.findPullRequestsByHead(branchName(itemId));
      const pr = prs.find((p) => p.number === outcome.pr_number) ?? prs[0];
      if (!pr) continue;
      let decision: "merged" | "closed" | null = null;
      if (pr.merged) decision = "merged";
      else if (pr.state === "closed") decision = "closed";
      if (decision !== null && applyDecision(ledger, runId, itemId, outcome, decision)) recorded++;
    } catch (e) {
      recordEvent(ledger, {
        runId,
        type: "decision_import_failed",
        itemId,
        detail: scrubError(e),
      });
      return recorded;
    }
  }
  return recorded;
}
