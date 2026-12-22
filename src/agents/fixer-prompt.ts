import type { RuleRecord } from "../memory/record.js";
import type { SonarIssue } from "../clients/sonar.js";
import { REASONS } from "../reasons.js";
import { hintText } from "./hints.js";

export const MAX_SECTION_CHARS = 3000;

export const SIMILAR_DIFF_CHARS = 1700;
export const SIMILAR_FAILED_DIFF_CHARS = 1200;

export interface SimilarExample {
  rule: string;
  file: string;
  trust: "merged" | "kept" | "failed" | "closed";
  reasonCode: string | null;
  diff: string;
}

export function similarLabel(ex: Pick<SimilarExample, "trust" | "reasonCode">): string {
  switch (ex.trust) {
    case "merged":
      return "Merged by a person.";
    case "kept":
      return "Kept: passed tests and SonarQube, not yet reviewed by a person.";
    case "closed":
      return "Closed by a person without merging.";
    default: {
      const known = ex.reasonCode !== null && ex.reasonCode in REASONS;
      const sentence = known ? REASONS[ex.reasonCode as keyof typeof REASONS].sentence : "The reason was not recorded.";
      return `Failed: ${sentence.endsWith(".") ? sentence.slice(0, -1) : sentence}.`;
    }
  }
}

export interface FixerPromptInput {
  item: { rule: string; file: string };
  issues: SonarIssue[];
  fileExcerpt: string;
  ruleName: string;
  limits: { maxFiles: number; maxLines: number };
  ruleRecord?: RuleRecord;
  withMemory?: boolean;
  /** Name of the regex hint, see `hints.ts`; defaults to `baseline`. */
  hint?: string | undefined;
  /** Resolved text of the hint, see `resolveHint`; wins over `hint`. */
  guidance?: string | undefined;
  similar?: SimilarExample[];
  lessons?: string[];
  examples?: { outcome: "merged" | "rejected"; diff: string }[];
  retry?: RetryInput;
}

export interface RetryInput {
  failure: string;
  previousDiff: string;
  reasonCode?: string;
}

/** Hunk headers and added or removed lines of a unified diff; file headers and context are dropped. */
export function changedLines(diff: string): string {
  return diff
    .split("\n")
    .filter((l) => l.startsWith("@@") || ((l.startsWith("+") || l.startsWith("-")) && !l.startsWith("+++") && !l.startsWith("---")))
    .join("\n");
}

function retryReason(code: string | undefined): string {
  if (code === undefined || !(code in REASONS)) return "It failed a check.";
  return REASONS[code as keyof typeof REASONS].sentence;
}

export function describeRuleRecord(r: RuleRecord): string {
  if (r.kept + r.rejected + r.merged + r.closed === 0) return "No earlier attempts on this rule.";
  const why = r.lastReasons.length > 0 ? ` (${r.lastReasons.join(", ")})` : "";
  return `This rule so far: ${r.kept} kept, ${r.rejected} rejected${why}, ${r.merged} merged by a person, ${r.closed} closed by a person.`;
}

export function truncate(text: string, max = MAX_SECTION_CHARS): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n[cut]`;
}

export function buildFixerPrompt(input: FixerPromptInput): string {
  const { item, issues, limits } = input;
  const out: string[] = [];
  out.push(`# Fix SonarQube rule ${item.rule}: ${input.ruleName}`, "");
  out.push(`File: \`${item.file}\``, "", "## Issues", "");
  for (const i of issues) out.push(`- line ${i.line ?? "unknown"}: ${i.message}`);
  out.push("", "## File excerpt", "", "```", input.fileExcerpt, "```", "");
  out.push(
    "## Limits",
    "",
    `- Change only \`${item.file}\` and \`*.test.*\` files next to it.`,
    `- Change at most ${limits.maxFiles} files and ${limits.maxLines} changed lines.`,
    "- Do not run commands.",
    "- Do not commit.",
    "- Never add or widen `eslint-disable`, `@ts-ignore`, `NOSONAR` or similar suppressions; fix the code.",
    "- Change nothing only if every rewrite would change behaviour, and then say which behaviour.",
    "",
    "## Task",
    "",
    "The SonarQube finding is the target. Change the code so SonarQube no longer reports this issue, while keeping behaviour the same. Do not argue that the finding is a false positive.",
    input.guidance ?? hintText(input.hint),
  );
  if (input.lessons && input.lessons.length > 0 && input.withMemory !== false) {
    out.push("", "## Lessons from past failures", "");
    for (const text of input.lessons) out.push(`- ${text}`);
  }
  if (input.ruleRecord && input.withMemory !== false) {
    out.push(
      "",
      "## Track record for this rule",
      "",
      describeRuleRecord(input.ruleRecord),
    );
  }
  if (input.similar && input.similar.length > 0 && input.withMemory !== false) {
    out.push("", "## Similar past fixes");
    for (const ex of input.similar) {
      const max = ex.trust === "failed" || ex.trust === "closed" ? SIMILAR_FAILED_DIFF_CHARS : SIMILAR_DIFF_CHARS;
      out.push(
        "",
        `### ${ex.rule} in \`${ex.file}\``,
        "",
        similarLabel(ex),
        "",
        "```diff",
        ex.diff.length <= max ? ex.diff : ex.diff.slice(0, max),
        "```",
      );
    }
  }
  if (input.examples && input.examples.length > 0) {
    out.push("", "## Past examples");
    for (const ex of input.examples) {
      out.push("", `### ${ex.outcome === "merged" ? "Merged" : "Rejected"}`, "", "```diff", ex.diff, "```");
    }
  }
  if (input.retry) {
    out.push(
      "",
      "## Previous attempt failed",
      "",
      `Your previous change for this issue is already in the file, and it failed: ${retryReason(input.retry.reasonCode)}`,
      "Edit your previous change so this failure goes away. Keep the original goal: SonarQube must no longer report the issue above, and the code must keep matching and doing exactly what it did before the change. Do not undo the change and stop there.",
      "The limits above count the whole change against the original code, not only this edit.",
      "",
      "Failure:",
      "",
      "```",
      truncate(input.retry.failure),
      "```",
      "",
      "Changed lines of your previous change:",
      "",
      "```diff",
      truncate(input.retry.previousDiff),
      "```",
    );
  }
  return `${out.join("\n")}\n`;
}
