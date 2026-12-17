import type { RuleRecord } from "../memory/record.js";
import type { SonarIssue } from "../clients/sonar.js";

export const MAX_SECTION_CHARS = 3000;

export interface FixerPromptInput {
  item: { rule: string; file: string };
  issues: SonarIssue[];
  fileExcerpt: string;
  ruleName: string;
  limits: { maxFiles: number; maxLines: number };
  ruleRecord?: RuleRecord;
  withMemory?: boolean;
  examples?: { outcome: "merged" | "rejected"; diff: string }[];
  retry?: { failure: string; previousDiff: string };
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
    "- If a safe fix is not possible, change nothing and say why.",
  );
  if (input.ruleRecord && input.withMemory !== false) {
    out.push(
      "",
      "## Track record for this rule",
      "",
      describeRuleRecord(input.ruleRecord),
    );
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
      "Failure:",
      "",
      "```",
      truncate(input.retry.failure),
      "```",
      "",
      "Previous diff:",
      "",
      "```diff",
      truncate(input.retry.previousDiff),
      "```",
    );
  }
  return `${out.join("\n")}\n`;
}
