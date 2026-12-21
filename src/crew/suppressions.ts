export interface AddedSuppression {
  file: string;
  line: number;
  text: string;
  kind: string;
}

const SUPPRESSION =
  /eslint-disable(?:-next-line|-line)?|@ts-ignore|@ts-expect-error|@ts-nocheck|NOSONAR|istanbul\s+ignore|c8\s+ignore|jshint\s+ignore|prettier-ignore/i;

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

interface Found {
  line: number;
  text: string;
  kind: string;
  rules: string[];
}

function kindOf(matched: string): string {
  return matched.toLowerCase().replace(/\s+/g, "-");
}

function rulesOf(rest: string): string[] {
  const head = rest.replace(/\*\/.*$/, "").split(/\s--(?:\s|$)/)[0] ?? "";
  return head
    .split(",")
    .map((r) => r.trim())
    .filter((r) => r.length > 0);
}

/** The suppression comment on one source line, or null. */
export function findSuppression(source: string): Omit<Found, "line"> | null {
  const m = SUPPRESSION.exec(source);
  if (m === null) return null;
  const kind = kindOf(m[0]);
  const text = source.slice(m.index).replace(/\s*\*\/\s*$/, "").trim();
  const rest = source.slice(m.index + m[0].length);
  return { text, kind, rules: kind.startsWith("eslint-disable") ? rulesOf(rest) : [] };
}

function isWidened(added: Found, removed: Found[]): boolean {
  if (removed.some((r) => r.text === added.text)) return false;
  if (!added.kind.startsWith("eslint-disable") || added.rules.length === 0) return true;
  const same = removed.filter((r) => r.kind.startsWith("eslint-disable"));
  if (same.some((r) => r.rules.length === 0)) return false;
  const known = new Set(same.flatMap((r) => r.rules));
  return added.rules.some((rule) => !known.has(rule));
}

/** Suppressions the diff adds or widens. Moved, unchanged and removed ones are not reported. */
export function addedSuppressions(diff: string): AddedSuppression[] {
  const out: AddedSuppression[] = [];
  let file = "";
  let removed: Found[] = [];
  let added: Found[] = [];
  let next = 0;

  const flush = (): void => {
    for (const a of added) {
      if (isWidened(a, removed)) out.push({ file, line: a.line, text: a.text, kind: a.kind });
    }
    removed = [];
    added = [];
  };

  for (const raw of diff.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      flush();
      file = "";
      continue;
    }
    if (raw.startsWith("+++ ")) {
      file = raw.slice(4).replace(/^b\//, "");
      continue;
    }
    if (raw.startsWith("--- ")) continue;
    const hunk = HUNK.exec(raw);
    if (hunk !== null) {
      next = Number(hunk[1]);
      continue;
    }
    if (raw.startsWith("+")) {
      const s = findSuppression(raw.slice(1));
      if (s !== null) added.push({ ...s, line: next });
      next += 1;
    } else if (raw.startsWith("-")) {
      const s = findSuppression(raw.slice(1));
      if (s !== null) removed.push({ ...s, line: 0 });
    } else if (raw.startsWith(" ")) {
      next += 1;
    }
  }
  flush();
  return out;
}
