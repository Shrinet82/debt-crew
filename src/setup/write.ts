import { MANAGED_KEYS, type EnvValues } from "./secrets.js";

export interface WriteFs {
  readText: (path: string) => Promise<string | undefined>;
  writeText: (path: string, text: string, mode: number) => Promise<void>;
  mkdirp: (dir: string) => Promise<void>;
}

export function envIgnored(gitignoreText: string): boolean {
  return gitignoreText
    .split("\n")
    .map((l) => l.trim())
    .some((l) => l === ".env" || l === "/.env" || l === ".env*" || l === "*.env");
}

export function needsQuotes(value: string): boolean {
  return /[\s#"'$\\`]/.test(value);
}

function formatValue(value: string): string {
  return needsQuotes(value) ? JSON.stringify(value) : value;
}

/** Renders a `.env`: managed keys are replaced in place, other lines are kept. */
export function renderEnv(existingText: string, values: EnvValues): string {
  const seen = new Set<string>();
  const lines = existingText === "" ? [] : existingText.replace(/\n$/, "").split("\n");
  const out = lines.map((line) => {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    const key = m?.[1];
    if (key === undefined || !(MANAGED_KEYS as readonly string[]).includes(key)) return line;
    seen.add(key);
    const v = values[key];
    return v === undefined ? line : `${key}=${formatValue(v)}`;
  });
  for (const key of MANAGED_KEYS) {
    const v = values[key];
    if (v !== undefined && !seen.has(key)) out.push(`${key}=${formatValue(v)}`);
  }
  return `${out.join("\n")}\n`;
}

export interface ConfigDiff {
  added: string[];
  removed: string[];
  changed: string[];
}

function flatten(value: unknown, prefix: string, into: Record<string, string>): void {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) flatten(v, prefix === "" ? k : `${prefix}.${k}`, into);
    return;
  }
  into[prefix] = JSON.stringify(value);
}

/** A key-level summary of what changes between two configs; values are config, never secrets. */
export function diffConfig(before: unknown, after: unknown): ConfigDiff {
  const a: Record<string, string> = {};
  const b: Record<string, string> = {};
  flatten(before, "", a);
  flatten(after, "", b);
  const diff: ConfigDiff = { added: [], removed: [], changed: [] };
  for (const k of Object.keys(b)) {
    if (!(k in a)) diff.added.push(k);
    else if (a[k] !== b[k]) diff.changed.push(`${k}: ${a[k]} -> ${b[k]}`);
  }
  for (const k of Object.keys(a)) if (!(k in b)) diff.removed.push(k);
  return diff;
}

export function isEmptyDiff(d: ConfigDiff): boolean {
  return d.added.length + d.removed.length + d.changed.length === 0;
}

export function stamp(now: Date): string {
  return now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

export type WriteOutcome =
  | { ok: true; configWritten: boolean; backup?: string }
  | { ok: false; reason: string };

/** Step 4: writes the validated config and the `.env`, backing up an existing one. */
export async function writeFiles(
  fs: WriteFs,
  paths: { configPath: string; configDir: string; envPath: string; gitignorePath: string },
  files: { configText: string; envValues: EnvValues },
  options: { writeConfig: boolean; now: Date },
): Promise<WriteOutcome> {
  const ignore = await fs.readText(paths.gitignorePath);
  if (ignore === undefined || !envIgnored(ignore)) {
    return { ok: false, reason: ".env is not listed in .gitignore; add a line `.env` there, then run setup again" };
  }
  const existing = await fs.readText(paths.envPath);
  let backup: string | undefined;
  if (existing !== undefined && existing !== "") {
    backup = `${paths.envPath}.bak-${stamp(options.now)}`;
    await fs.writeText(backup, existing, 0o600);
  }
  await fs.writeText(paths.envPath, renderEnv(existing ?? "", files.envValues), 0o600);
  if (options.writeConfig) {
    await fs.mkdirp(paths.configDir);
    await fs.writeText(paths.configPath, files.configText, 0o644);
  }
  return { ok: true, configWritten: options.writeConfig, backup };
}
