import { redact } from "../clients/http.js";
import type { CheckResult } from "./checks.js";
import type { Prompter } from "./prompts.js";

export type EnvValues = Record<string, string>;

export const MANAGED_KEYS = [
  "GITHUB_TOKEN",
  "SONAR_TOKEN",
  "AWS_PROFILE",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_REGION",
  "DISCORD_WEBHOOK_URL",
] as const;

export const LIVE_TIMEOUT_MS = 8000;

export function parseEnv(text: string): EnvValues {
  const out: EnvValues = {};
  for (const raw of text.split("\n")) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(raw);
    if (!m) continue;
    const value = (m[2] ?? "").trim().replace(/^(['"])(.*)\1$/, "$2");
    if (value.length > 0) out[m[1] as string] = value;
  }
  return out;
}

export function secretValues(values: EnvValues): string[] {
  return Object.values(values).filter((v) => v.length > 0);
}

export function redactAll(text: string, values: EnvValues): string {
  return redact(text, secretValues(values));
}

async function secretWithKeep(p: Prompter, label: string, current: string | undefined): Promise<string> {
  const hint = current ? " (Enter keeps the saved value)" : "";
  const typed = await p.askSecret(`${label}${hint}`);
  return typed === "" ? (current ?? "") : typed;
}

export const DEFAULT_AWS_REGION = "us-east-1";

/** The region of a profile in the text of an AWS config file. */
export function parseProfileRegion(text: string, profile: string): string | undefined {
  const wanted = profile === "default" ? "default" : `profile ${profile}`;
  let inside = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const section = /^\[\s*(.*?)\s*\]$/.exec(line);
    if (section) {
      inside = (section[1] ?? "").replace(/\s+/g, " ") === wanted;
      continue;
    }
    if (!inside) continue;
    const m = /^region\s*=\s*(\S+)/.exec(line);
    if (m) return m[1];
  }
  return undefined;
}

export type ProfileRegion = (profile: string) => Promise<string | undefined>;

/** Step 3, collection: hidden input, Enter keeps an existing value. */
export async function collectSecrets(
  p: Prompter,
  existing: EnvValues,
  say: (text: string) => void,
  profileRegion?: ProfileRegion,
): Promise<EnvValues> {
  const out: EnvValues = {};
  const set = (k: string, v: string): void => {
    if (v !== "") out[k] = v;
  };
  set("GITHUB_TOKEN", await secretWithKeep(p, "GitHub token", existing.GITHUB_TOKEN));
  set("SONAR_TOKEN", await secretWithKeep(p, "Sonar token", existing.SONAR_TOKEN));
  const profile = await p.ask("AWS profile name (blank to enter access keys)", existing.AWS_PROFILE);
  if (profile !== "") {
    set("AWS_PROFILE", profile);
    if (profileRegion) {
      const found = await profileRegion(profile);
      set("AWS_REGION", await p.ask("AWS region", existing.AWS_REGION ?? found ?? DEFAULT_AWS_REGION));
    }
  } else {
    say("  Enter the AWS access keys instead.");
    set("AWS_ACCESS_KEY_ID", await secretWithKeep(p, "AWS access key id", existing.AWS_ACCESS_KEY_ID));
    set("AWS_SECRET_ACCESS_KEY", await secretWithKeep(p, "AWS secret access key", existing.AWS_SECRET_ACCESS_KEY));
    set("AWS_REGION", await p.ask("AWS region", existing.AWS_REGION ?? DEFAULT_AWS_REGION));
  }
  set("DISCORD_WEBHOOK_URL", await secretWithKeep(p, "Discord webhook URL, optional", existing.DISCORD_WEBHOOK_URL));
  return out;
}

export interface LiveResponse {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}

export type LiveFetch = (
  url: string,
  init: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<LiveResponse>;

export interface LiveTarget {
  repo: string;
  crewRepo?: string;
  sonarOrg: string;
  sonarProject: string;
  agentModel: string;
}

export interface LiveDeps {
  fetch: LiveFetch;
  bedrock: (model: string, env: EnvValues) => Promise<void>;
  timeoutMs?: number;
}

type Verdict = Pick<CheckResult, "status" | "detail" | "hint">;

async function guarded(
  deps: LiveDeps,
  values: EnvValues,
  id: string,
  label: string,
  run: (signal: AbortSignal) => Promise<Verdict>,
): Promise<CheckResult> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), deps.timeoutMs ?? LIVE_TIMEOUT_MS);
  try {
    return { id, label, required: true, ...(await run(ctl.signal)) };
  } catch (e) {
    const why = ctl.signal.aborted ? "timed out" : e instanceof Error ? e.message : String(e);
    return {
      id,
      label,
      required: true,
      status: "fail",
      detail: redactAll(`could not check: ${why}`, values).slice(0, 200),
      hint: "check the network and try again",
    };
  } finally {
    clearTimeout(timer);
  }
}

const GITHUB_API = "https://api.github.com";
const SONAR_API = "https://sonarcloud.io";

async function repoVerdict(
  deps: LiveDeps,
  signal: AbortSignal,
  token: string,
  repo: string,
  needPush: boolean,
  fixes: { missing: string; noPush: string },
): Promise<Verdict> {
  const r = await deps.fetch(`${GITHUB_API}/repos/${repo}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
    signal,
  });
  if (r.status === 401) return { status: "fail", detail: "token rejected (401)", hint: "create a new token and retry" };
  if (!r.ok) return { status: "fail", detail: `${repo} answered ${r.status}`, hint: fixes.missing };
  const body = (await r.json()) as { permissions?: { push?: boolean } };
  if (needPush && body.permissions?.push !== true) {
    return { status: "fail", detail: `no push permission on ${repo}`, hint: fixes.noPush };
  }
  return { status: "ok", detail: needPush ? `${repo} reachable with push access` : `${repo} reachable` };
}

async function sonarVerdict(
  deps: LiveDeps,
  signal: AbortSignal,
  token: string,
  t: LiveTarget,
): Promise<Verdict> {
  const qs = new URLSearchParams({ organization: t.sonarOrg, projects: t.sonarProject });
  const r = await deps.fetch(`${SONAR_API}/api/projects/search?${qs.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  if (r.status === 401) return { status: "fail", detail: "token rejected (401)", hint: "create a new Sonar token and retry" };
  if (!r.ok) return { status: "fail", detail: `Sonar answered ${r.status}`, hint: "check the organization key and the token" };
  const body = (await r.json()) as { components?: unknown[] };
  if ((body.components?.length ?? 0) === 0) {
    return {
      status: "fail",
      detail: `project ${t.sonarProject} not found in ${t.sonarOrg}`,
      hint: "check the project key and organization in SonarCloud",
    };
  }
  return { status: "ok", detail: `project ${t.sonarProject} found` };
}

export function checkDiscordShape(url: string | undefined): CheckResult {
  const base = { id: "live:discord", label: "Discord webhook", required: false };
  if (!url) return { ...base, status: "warn", detail: "not set", hint: "optional; add DISCORD_WEBHOOK_URL for notices" };
  const ok = /^https:\/\/(?:discord(?:app)?\.com)\/api\/webhooks\/\d+\/[\w-]+$/.test(url);
  return ok
    ? { ...base, status: "ok", detail: "URL shape looks right (nothing was sent)" }
    : {
        ...base,
        status: "fail",
        detail: "URL does not look like a Discord webhook",
        hint: "copy it again from Discord: Channel settings, Integrations, Webhooks",
      };
}

/** Step 3, validation: each check is independent and never carries a secret value. */
export async function validateLive(deps: LiveDeps, values: EnvValues, t: LiveTarget): Promise<CheckResult[]> {
  const gh = values.GITHUB_TOKEN ?? "";
  const results: CheckResult[] = [];
  results.push(
    await guarded(deps, values, "live:github-target", "GitHub target repo", (s) =>
      repoVerdict(deps, s, gh, t.repo, true, {
        missing: "check the repo name and that the token can see it",
        noPush: "give the token Contents: write on the target repo (fine-grained) or the repo scope (classic)",
      }),
    ),
  );
  if (t.crewRepo) {
    const crew = t.crewRepo;
    results.push(
      await guarded(deps, values, "live:github-crew", "GitHub crew repo", (s) =>
        repoVerdict(deps, s, gh, crew, false, {
          missing: "grant the token access to the crew repo; it needs Contents: write to send the report dispatch",
          noPush: "",
        }),
      ),
    );
  }
  results.push(
    await guarded(deps, values, "live:sonar", "Sonar project", (s) => sonarVerdict(deps, s, values.SONAR_TOKEN ?? "", t)),
  );
  results.push(
    await guarded(deps, values, "live:bedrock", "Bedrock", async () => {
      await deps.bedrock(t.agentModel, values);
      return { status: "ok", detail: `${t.agentModel} answered` };
    }).then((r) =>
      r.status === "fail" && r.detail.startsWith("could not check")
        ? { ...r, hint: "check the AWS profile or keys, the region, and model access in Bedrock" }
        : r,
    ),
  );
  results.push(checkDiscordShape(values.DISCORD_WEBHOOK_URL));
  return results;
}

export function liveFailed(results: readonly CheckResult[]): boolean {
  return results.some((r) => r.status === "fail");
}
