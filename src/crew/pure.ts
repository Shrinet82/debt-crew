import { basename, dirname } from "node:path/posix";
import type { SonarIssue } from "../clients/sonar.js";
import type { Json } from "../ledger/db.js";
import { parsePsLine, trimTrailingSlashes } from "../text.js";

export const TARGET_LINE_WINDOW = 3;
export const EXCERPT_RADIUS = 15;
export const SUMMARY_CHARS = 200;

export function asRecord(value: Json | null | undefined): Record<string, Json> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}

export function asString(value: Json | undefined): string | null {
  return typeof value === "string" ? value : null;
}

export function asNumber(value: Json | undefined): number | null {
  return typeof value === "number" ? value : null;
}

export function asStringArray(value: Json | undefined): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

export function cut(text: string, max = SUMMARY_CHARS): string {
  return text.length <= max ? text : text.slice(0, max);
}

export function numberedExcerpt(
  content: string,
  lines: (number | null)[],
  radius = EXCERPT_RADIUS,
): string {
  const all = content.split("\n");
  if (all[all.length - 1] === "") all.pop();
  if (all.length === 0) return "";
  const known = lines.filter((l): l is number => l !== null && l >= 1);
  let lo = 1;
  let hi = Math.min(all.length, radius * 2 + 1);
  if (known.length > 0) {
    lo = Math.max(1, Math.min(...known) - radius);
    hi = Math.min(all.length, Math.max(...known) + radius);
  }
  const width = String(hi).length;
  const out: string[] = [];
  for (let n = lo; n <= hi; n++) out.push(`${String(n).padStart(width)}  ${all[n - 1] ?? ""}`);
  return out.join("\n");
}

export function isInScope(changed: string, itemFile: string): boolean {
  if (changed === itemFile) return true;
  return dirname(changed) === dirname(itemFile) && /\.test\./.test(basename(changed));
}

export function outOfScopeFiles(changed: string[], itemFile: string): string[] {
  return changed.filter((f) => !isInScope(f, itemFile));
}

export interface OriginalIssue {
  rule: string;
  file: string;
  line: number | null;
}

export function countTargetIssues(originals: OriginalIssue[], current: SonarIssue[]): number {
  return current.filter((c) =>
    originals.some(
      (o) =>
        o.rule === c.rule &&
        o.file === c.file &&
        o.line !== null &&
        c.line !== null &&
        Math.abs(o.line - c.line) <= TARGET_LINE_WINDOW,
    ),
  ).length;
}

export interface PrBodyInput {
  rule: string;
  file: string;
  issues: { line: number | null; message: string }[];
  summary: string;
}

export function buildPrBody(input: PrBodyInput): string {
  const lines = [
    `Rule: \`${input.rule}\``,
    `File: \`${input.file}\``,
    "",
    "Issues:",
    ...input.issues.map((i) => `- line ${i.line ?? "unknown"}: ${i.message}`),
    "",
    `Fixer summary: ${cut(input.summary)}`,
    "",
    "Opened by Debt Crew. Kept only if build, tests, lint and SonarQube pass.",
  ];
  return `${lines.join("\n")}\n`;
}

export function parseTirionPids(psOutput: string, workDir: string): number[] {
  const marker = `${trimTrailingSlashes(workDir)}/worktrees/`;
  const pids: number[] = [];
  for (const line of psOutput.split("\n")) {
    const m = parsePsLine(line);
    if (!m) continue;
    const args = m.args;
    if (/(^|[\s/])tirion(\s|$)/.test(args) && args.includes(marker)) pids.push(m.pid);
  }
  return pids;
}
