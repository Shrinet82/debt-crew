import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Exec } from "../src/setup/checks.js";
import { HELP_TEXT, runCli, type CliDeps } from "../src/setup/cli.js";
import { checkEnvKeys } from "../src/setup/doctor.js";
import { finishLines } from "../src/setup/finish.js";
import type { Prompter } from "../src/setup/prompts.js";
import { collectSecrets, DEFAULT_AWS_REGION, parseProfileRegion } from "../src/setup/secrets.js";
import type { WriteFs } from "../src/setup/write.js";
import { secretsFromEnv, type WizardDeps } from "../src/setup/wizard.js";

const AWS_CONFIG = `[default]
region = eu-west-1

[profile dev]
output = json
region = ap-south-1

[profile bare]
output = json
`;

function prompter(answers: string[]): Prompter & { asked: string[] } {
  const queue = [...answers];
  const asked: string[] = [];
  const next = (q: string): string => {
    asked.push(q);
    return queue.shift() ?? "";
  };
  return {
    asked,
    ask: async (q, fb) => {
      const v = next(q);
      return v === "" ? (fb ?? "") : v;
    },
    askSecret: async (q) => next(q),
    confirm: async (q, fb) => (next(q) === "" ? fb : true),
    close: () => {},
  };
}

describe("parseProfileRegion", () => {
  it("finds the default and named profiles", () => {
    expect(parseProfileRegion(AWS_CONFIG, "default")).toBe("eu-west-1");
    expect(parseProfileRegion(AWS_CONFIG, "dev")).toBe("ap-south-1");
  });
  it("returns nothing for a profile without a region or an unknown one", () => {
    expect(parseProfileRegion(AWS_CONFIG, "bare")).toBeUndefined();
    expect(parseProfileRegion(AWS_CONFIG, "nope")).toBeUndefined();
  });
});

describe("collectSecrets region", () => {
  it("defaults to the profile region", async () => {
    const p = prompter(["", "", "dev", "", ""]);
    const v = await collectSecrets(p, {}, () => {}, async (n) => parseProfileRegion(AWS_CONFIG, n));
    expect(v.AWS_REGION).toBe("ap-south-1");
    expect(v.AWS_PROFILE).toBe("dev");
  });
  it("falls back to us-east-1 when the profile has none", async () => {
    const v = await collectSecrets(prompter(["", "", "bare", "", ""]), {}, () => {}, async () => undefined);
    expect(v.AWS_REGION).toBe(DEFAULT_AWS_REGION);
  });
  it("takes a typed region", async () => {
    const v = await collectSecrets(prompter(["", "", "dev", "us-west-2", ""]), {}, () => {}, async () => "x");
    expect(v.AWS_REGION).toBe("us-west-2");
  });
  it("asks for the region with access keys, defaulting to us-east-1", async () => {
    const v = await collectSecrets(prompter(["", "", "", "ak", "sk", "", ""]), {}, () => {});
    expect(v.AWS_REGION).toBe("us-east-1");
  });
});

describe("secretsFromEnv region", () => {
  const base = { GITHUB_TOKEN: "g", SONAR_TOKEN: "s", AWS_PROFILE: "p" };
  it("prefers the environment", () => {
    expect(secretsFromEnv({ ...base, AWS_REGION: "env-1" }, {}, { flag: "flag-1", profile: "prof-1" }).values.AWS_REGION).toBe("env-1");
  });
  it("then the flag, then the profile, then the default", () => {
    expect(secretsFromEnv(base, {}, { flag: "flag-1", profile: "prof-1" }).values.AWS_REGION).toBe("flag-1");
    expect(secretsFromEnv(base, {}, { profile: "prof-1" }).values.AWS_REGION).toBe("prof-1");
    expect(secretsFromEnv(base, {}).values.AWS_REGION).toBe("us-east-1");
  });
  it("accepts access keys without a region", () => {
    const s = secretsFromEnv({ GITHUB_TOKEN: "g", SONAR_TOKEN: "s", AWS_ACCESS_KEY_ID: "a", AWS_SECRET_ACCESS_KEY: "b" }, {});
    expect(s.missing).toEqual([]);
  });
});

function yesRun(args: string[], env: Record<string, string>, profileRegion?: (p: string) => Promise<string | undefined>) {
  const files = new Map<string, { text: string; mode: number }>([["/repo/.gitignore", { text: ".env\n", mode: 0o644 }]]);
  const fs: WriteFs = {
    readText: async (p) => files.get(p)?.text,
    writeText: async (p, text, mode) => void files.set(p, { text, mode }),
    mkdirp: async () => {},
  };
  const exec: Exec = async (cmd, a) =>
    cmd === "git" && a.includes("get-url")
      ? { code: 0, stdout: "git@github.com:o/c.git\n", stderr: "" }
      : { code: 0, stdout: cmd === "which" ? "/usr/bin/tirion\n" : `${cmd} 1.0\n`, stderr: "" };
  const wizard: WizardDeps = {
    exec,
    prompter: () => prompter([]),
    live: {
      fetch: async (url) => ({
        ok: true,
        status: 200,
        json: async () => (url.includes("sonarcloud") ? { components: [{}] } : { permissions: { push: true } }),
      }),
      bedrock: async () => {},
      timeoutMs: 200,
    },
    fs,
    repoRoot: "/repo",
    configPath: "/work/c.json",
    configDir: "/work",
    envPath: "/repo/.env",
    gitignorePath: "/repo/.gitignore",
    now: () => new Date(0),
    profileRegion,
  };
  const deps: CliDeps = {
    wizard,
    exec,
    env: {},
    nodeVersion: "v22.19.0",
    minNode: ">=22.18",
    workDir: "/work",
    configPath: "/work/c.json",
    envPath: "/repo/.env",
    dashboardPort: 8787,
    readFile: async () => "",
    fetch: async () => ({ ok: true, status: 200 }),
    lastRun: async () => undefined,
    fs: { ensureWritable: async () => {}, freeBytes: async () => 10 * 1024 ** 3 },
  };
  let out = "";
  const io = { out: (t: string) => (out += t), err: (t: string) => (out += t), isTTY: false, env };
  const flags = ["--yes", "--repo", "me/app", "--sonar-org", "o", "--sonar-project", "k", "--tirion-model", "m", "--no-systemd", "--skip-dry-run"];
  return runCli(["setup", ...flags, ...args], io, deps).then((code) => ({ code, files, out }));
}

describe("setup --yes writes the region", () => {
  const env = { GITHUB_TOKEN: "ghtok", SONAR_TOKEN: "sontok", AWS_PROFILE: "dev" };
  it("uses --aws-region", async () => {
    const r = await yesRun(["--aws-region", "eu-central-1"], env, async () => "ap-south-1");
    expect(r.files.get("/repo/.env")?.text).toContain("AWS_REGION=eu-central-1");
  });
  it("uses the profile region without a flag", async () => {
    const r = await yesRun([], env, async () => "ap-south-1");
    expect(r.files.get("/repo/.env")?.text).toContain("AWS_REGION=ap-south-1");
  });
  it("applies the default", async () => {
    const r = await yesRun([], env);
    expect(r.files.get("/repo/.env")?.text).toContain("AWS_REGION=us-east-1");
  });
  it("prefers AWS_REGION from the environment", async () => {
    const r = await yesRun(["--aws-region", "x-1"], { ...env, AWS_REGION: "sa-east-1" });
    expect(r.files.get("/repo/.env")?.text).toContain("AWS_REGION=sa-east-1");
  });
});

describe("doctor and wording", () => {
  it("lists AWS_REGION presence", () => {
    const has = checkEnvKeys(["AWS_REGION"]).find((c) => c.id === "env:AWS_REGION");
    const lacks = checkEnvKeys([]).find((c) => c.id === "env:AWS_REGION");
    expect(has?.status).toBe("ok");
    expect(lacks?.status).toBe("warn");
  });
  it("says npm run doctor and never npx debt-crew", () => {
    expect(finishLines("h", new Date(0)).join("\n")).toContain("npm run doctor");
    expect(HELP_TEXT).toContain("npm run doctor");
    expect(HELP_TEXT).toContain("--aws-region");
    const fixHints = checkEnvKeys([]).map((c) => c.hint ?? "");
    expect(fixHints.join("\n")).not.toContain("npx debt-crew");
    expect(finishLines("h", new Date(0)).join("\n")).not.toContain("npx debt-crew");
    expect(HELP_TEXT).not.toContain("npx debt-crew");
  });
  it("keeps the npm scripts and no npx mention in sources", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts.setup).toBe("npm run build && node dist/cli/debt-crew.js setup");
    expect(pkg.scripts.doctor).toBe("node dist/cli/debt-crew.js doctor");
    for (const f of ["src/setup/doctor.ts", "src/setup/wizard.ts", "src/setup/finish.ts", "src/setup/cli.ts", "README.md", "docs/setup-systemd.md"]) {
      expect(readFileSync(f, "utf8")).not.toContain("npx debt-crew");
    }
  });
});
