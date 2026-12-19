import { diffText, showFileAt } from "../clients/git.js";
import { redact } from "../clients/http.js";
import { getItem, type OutcomeDetail } from "../ledger/db.js";
import type { StepContext } from "../crew/attempt.js";
import { asNumber, asRecord, asString, cut, numberedExcerpt } from "../crew/pure.js";

export const DIFF_MAX_CHARS = 6000;
export const CONTEXT_MAX_CHARS = 3000;
const ERROR_MAX_CHARS = 300;

/** Removes secrets from free text without shortening it. */
export function scrubText(text: string): string {
  return redact(text)
    .replace(/(:\/\/)[^@\s/]+@/g, "$1[redacted]@")
    .replace(/\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]+/g, "[redacted]");
}

export function scrubError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return cut(scrubText(text), ERROR_MAX_CHARS);
}

async function guarded<T>(label: string, errors: string[], read: () => Promise<T> | T): Promise<T | null> {
  try {
    return await read();
  } catch (e) {
    errors.push(`${label}: ${scrubError(e)}`);
    return null;
  }
}

/** Reads what the fix was for the attempt in `ctx`. Never throws; failed fields come back null. */
export async function readOutcomeDetail(ctx: StepContext, targetDir: string): Promise<OutcomeDetail> {
  const errors: string[] = [];
  const detail: OutcomeDetail = {
    runId: ctx.runId,
    ruleKey: null,
    file: null,
    linesChanged: null,
    diff: null,
    context: null,
    issueMessages: null,
    prNumber: null,
    detailError: null,
  };
  try {
    const item = getItem(ctx.ledger, ctx.itemId);
    detail.ruleKey = item?.ruleKey ?? null;
    detail.file = item?.file ?? null;
    detail.linesChanged = asNumber(asRecord(ctx.prior("local_checks")).linesChanged);
    detail.prNumber = asNumber(asRecord(ctx.prior("pr_opened")).number);

    const issues = asRecord(ctx.prior("claimed")).issues;
    const list = Array.isArray(issues) ? issues.map((i) => asRecord(i)) : [];
    detail.issueMessages = JSON.stringify(list.map((i) => asString(i.message) ?? ""));

    const fixed = asRecord(ctx.prior("fixed"));
    const fixSha = fixed.ok === true ? asString(fixed.sha) : null;
    const base = item?.baseSha ?? null;
    if (fixSha !== null && base !== null) {
      const text = await guarded("diff", errors, () => diffText(targetDir, base, fixSha));
      detail.diff = text === null ? null : cut(text, DIFF_MAX_CHARS);
    }
    if (item && base !== null) {
      const content = await guarded("context", errors, () => showFileAt(targetDir, base, item.file));
      if (content !== null) {
        detail.context = cut(
          numberedExcerpt(
            content,
            list.map((i) => asNumber(i.line)),
          ),
          CONTEXT_MAX_CHARS,
        );
      }
    }
  } catch (e) {
    errors.push(scrubError(e));
  }
  detail.detailError = errors.length > 0 ? cut(errors.join("; "), ERROR_MAX_CHARS) : null;
  return detail;
}
