import { createHash } from "node:crypto";
import type { SonarIssue } from "../clients/sonar.js";

export interface PlanOptions {
  types: string[];
  severities: string[];
  excludeGlobs: string[];
  maxIssuesPerItem: number;
  knownItemIds: Iterable<string>;
  pausedRules: Iterable<string>;
}

export interface WorkItem {
  id: string;
  rule: string;
  file: string;
  severity: string;
  issues: SonarIssue[];
}

const SEVERITY_ORDER = ["BLOCKER", "CRITICAL", "MAJOR", "MINOR", "INFO"];

const severityRank = (s: string): number => {
  const i = SEVERITY_ORDER.indexOf(s);
  return i === -1 ? SEVERITY_ORDER.length : i;
};

export function globToRegExp(glob: string): RegExp {
  let src = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] as string;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") {
          i++;
          src += "(?:.*/)?";
        } else {
          src += ".*";
        }
      } else {
        src += "[^/]*";
      }
    } else {
      src += c.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${src}$`);
}

export function matchesGlob(path: string, glob: string): boolean {
  return globToRegExp(glob).test(path);
}

const SKIP_DIRS = new Set(["test", "tests", "__tests__", "dist", "generated"]);
const SKIP_NAME = /(?:\.test\.|\.spec\.|\.min\.js$|\.lock$)/;
const LOCKFILES = new Set(["package-lock.json", "yarn.lock", "pnpm-lock.yaml", "npm-shrinkwrap.json"]);

export function isAlwaysExcluded(file: string): boolean {
  const parts = file.split("/");
  const name = parts[parts.length - 1] as string;
  if (parts.slice(0, -1).some((p) => SKIP_DIRS.has(p))) return true;
  return SKIP_NAME.test(name) || LOCKFILES.has(name);
}

export function itemId(rule: string, file: string): string {
  return createHash("sha1").update(`sonar:${rule}:${file}`).digest("hex").slice(0, 10);
}

const lineKey = (l: number | null): number => l ?? Number.MAX_SAFE_INTEGER;

export function planItems(issues: SonarIssue[], opts: PlanOptions): WorkItem[] {
  const types = new Set(opts.types);
  const severities = new Set(opts.severities);
  const known = new Set(opts.knownItemIds);
  const paused = new Set(opts.pausedRules);
  const globs = opts.excludeGlobs.map(globToRegExp);

  const groups = new Map<string, SonarIssue[]>();
  for (const issue of issues) {
    if (!types.has(issue.type) || !severities.has(issue.severity)) continue;
    if (paused.has(issue.rule)) continue;
    if (isAlwaysExcluded(issue.file) || globs.some((g) => g.test(issue.file))) continue;
    const key = `${issue.rule}\u0000${issue.file}`;
    const list = groups.get(key);
    if (list) list.push(issue);
    else groups.set(key, [issue]);
  }

  const items: WorkItem[] = [];
  for (const list of groups.values()) {
    const first = list[0] as SonarIssue;
    const id = itemId(first.rule, first.file);
    if (known.has(id)) continue;
    const chosen = [...list]
      .sort((a, b) => lineKey(a.line) - lineKey(b.line) || a.key.localeCompare(b.key))
      .slice(0, Math.max(0, opts.maxIssuesPerItem));
    if (chosen.length === 0) continue;
    const severity = chosen.reduce(
      (best, i) => (severityRank(i.severity) < severityRank(best) ? i.severity : best),
      chosen[0]!.severity,
    );
    items.push({ id, rule: first.rule, file: first.file, severity, issues: chosen });
  }

  return items.sort(
    (a, b) =>
      severityRank(a.severity) - severityRank(b.severity) ||
      a.file.localeCompare(b.file) ||
      a.rule.localeCompare(b.rule),
  );
}
