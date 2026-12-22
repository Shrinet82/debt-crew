import { describe, expect, it } from "vitest";
import { configSchema, EXIT_CONFIG } from "../src/config.js";
import { checkPackageManager, packageManagerNeeded, type Exec } from "../src/setup/checks.js";
import { parseArgs, runCli, type CliDeps } from "../src/setup/cli.js";
import { detectedLine, lookupTarget, resolveTarget, savedTarget, scriptsOf } from "../src/setup/detect.js";
import type { Prompter } from "../src/setup/prompts.js";
import type { LiveFetch, LiveResponse } from "../src/setup/secrets.js";
import type { WriteFs } from "../src/setup/write.js";
import type { WizardDeps } from "../src/setup/wizard.js";

const CONFIG = "/work/c.json";

interface Repo {
  branch?: string;
  files?: string[];
  scripts?: Record<string, string>;
}

const SCRIPTS = { build: "b", test: "t", lint: "l" };

function response(body: unknown, status = 200): LiveResponse {
  return { ok: status === 200, status, json: async () => body };
}

function github(repo: Repo = {}) {
  const urls: string[] = [];
  const files = repo.files ?? ["package.json", "pnpm-lock.yaml"];
  const fetch: LiveFetch = async (url) => {
    urls.push(url);
    if (url.includes("sonarcloud")) return response({ components: [{}] });
    if (url.includes("/contents/package.json")) {
      const pkg = JSON.stringify({ scripts: repo.scripts ?? SCRIPTS });
      return response({ content: Buffer.from(pkg).toString("base64"), encoding: "base64" });
    }
    if (url.includes("/contents")) return response(files.map((name) => ({ name })));
    return response({ default_branch: repo.branch ?? "develop", permissions: { push: true } });
  };
  return { fetch, urls };
}

const down: LiveFetch = async () => {
  throw new Error("offline");
};

const savedConfig = (repo: string) =>
  JSON.stringify({
    target: { repo, defaultBranch: "release", installCmd: "my install", buildCmd: "my build", testCmd: "my test", lintCmd: "my lint" },
    sonar: { org: "o", targetProjectKey: "k" },
    tirion: { bin: "/usr/bin/tirion", profile: "p", model: "m" },
  });

interface Run {
  fetch?: LiveFetch;
  args?: string[];
  config?: string;
  missingBinary?: string;
  answers?: string[];
}

async function setup(run: Run = {}) {
  const files = new Map<string, string>([["/repo/.gitignore", ".env\n"]]);
  if (run.config) files.set(CONFIG, run.config);
  const fs: WriteFs = {
    readText: async (p) => files.get(p),
    writeText: async (p, t) => void files.set(p, t),
    mkdirp: async () => {},
  };
  const exec: Exec = async (cmd, a) => {
    if (cmd === "git" && a.includes("get-url")) return { code: 0, stdout: "git@github.com:o/c.git\n", stderr: "" };
    if (cmd === "which" && a[0] === run.missingBinary) return { code: 1, stdout: "", stderr: "" };
    return { code: 0, stdout: cmd === "which" ? "/usr/bin/tirion\n" : `${cmd} 1.0\n`, stderr: "" };
  };
  const queue = [...(run.answers ?? [])];
  const asked: string[] = [];
  const prompter: Prompter = {
    ask: async (q, fb) => {
      asked.push(`${q} [${fb ?? ""}]`);
      const v = queue.shift() ?? "";
      return v === "" ? (fb ?? "") : v;
    },
    askSecret: async () => queue.shift() ?? "",
    confirm: async (_q, fb) => fb,
    close: () => {},
  };
  const wizard: WizardDeps = {
    exec,
    prompter: () => prompter,
    live: { fetch: run.fetch ?? github().fetch, bedrock: async () => {}, timeoutMs: 200 },
    fs,
    repoRoot: "/repo",
    configPath: CONFIG,
    configDir: "/work",
    envPath: "/repo/.env",
    gitignorePath: "/repo/.gitignore",
    now: () => new Date(0),
  };
  const deps: CliDeps = {
    wizard,
    exec,
    env: {},
    nodeVersion: "v22.19.0",
    minNode: ">=22.18",
    workDir: "/work",
    configPath: CONFIG,
    envPath: "/repo/.env",
    dashboardPort: 8787,
    readFile: async (p) => {
      const t = files.get(p);
      if (t === undefined) throw new Error("ENOENT");
      return t;
    },
    fetch: async () => ({ ok: true, status: 200 }),
    lastRun: async () => undefined,
    fs: { ensureWritable: async () => {}, freeBytes: async () => 10 * 1024 ** 3 },
  };
  let out = "";
  const env = { GITHUB_TOKEN: "ghtok", SONAR_TOKEN: "sontok", AWS_PROFILE: "p" };
  const io = { out: (t: string) => (out += t), err: (t: string) => (out += t), isTTY: false, env };
  const flags = run.answers
    ? []
    : ["--yes", "--repo", "me/app", "--sonar-org", "o", "--sonar-project", "k", "--tirion-model", "m", "--tirion-bin", "/usr/bin/tirion"];
  const code = await runCli(["setup", ...flags, ...(run.args ?? [])], io, deps);
  const written = files.get(CONFIG);
  const target = written ? configSchema.parse(JSON.parse(written)).target : undefined;
  return { code, out, target, asked };
}

describe("lookupTarget", () => {
  it.each([
    ["pnpm", ["package.json", "pnpm-lock.yaml"]],
    ["yarn", ["package.json", "yarn.lock"]],
    ["npm", ["package.json", "package-lock.json"]],
  ])("detects %s", async (manager, files) => {
    const d = await lookupTarget(github({ files }).fetch, "me/app");
    expect(d).toEqual({ defaultBranch: "develop", packageManager: manager, scripts: ["build", "test", "lint"] });
    expect(detectedLine(d)).toBe(`detected: branch develop, ${manager}`);
  });

  it("reads the files of the chosen branch and sends the token", async () => {
    const g = github();
    const seen: (string | undefined)[] = [];
    await lookupTarget(
      (url, init) => {
        seen.push(init.headers?.Authorization);
        return g.fetch(url, init);
      },
      "me/app",
      { branch: "a/b", token: "tok" },
    );
    expect(g.urls[1]).toBe("https://api.github.com/repos/me/app/contents?ref=a%2Fb");
    expect(seen).toEqual(["Bearer tok", "Bearer tok", "Bearer tok"]);
  });

  it("finds nothing when the API fails", async () => {
    expect(await lookupTarget(down, "me/app")).toEqual({});
    expect(await lookupTarget(async () => response({}, 404), "me/app")).toEqual({});
    expect(detectedLine({})).toBeUndefined();
  });

  it("skips scripts it cannot read", async () => {
    expect((await lookupTarget(github({ files: [] }).fetch, "me/app")).scripts).toBeUndefined();
    expect(scriptsOf(undefined)).toBeUndefined();
    expect(scriptsOf({ content: Buffer.from("{oops").toString("base64") })).toBeUndefined();
    expect(scriptsOf({ content: Buffer.from("null").toString("base64") })).toBeUndefined();
    expect(scriptsOf({ content: Buffer.from("{}").toString("base64") })).toEqual([]);
  });
});

describe("resolveTarget", () => {
  const saved = configSchema.parse(JSON.parse(savedConfig("Me/App")));

  it("lets flags beat the saved config, and the saved config beat detection", () => {
    const detected = { defaultBranch: "develop", packageManager: "yarn" as const, scripts: [] };
    const same = savedTarget(saved, "me/app");
    expect(resolveTarget(detected, same, {}).values).toEqual({
      defaultBranch: "release", installCmd: "my install", buildCmd: "my build", testCmd: "my test", lintCmd: "my lint",
    });
    const flags = { branch: "f", installCmd: "i", buildCmd: "b", testCmd: "t", lintCmd: "l" };
    expect(resolveTarget(detected, same, flags).values).toEqual({
      defaultBranch: "f", installCmd: "i", buildCmd: "b", testCmd: "t", lintCmd: "l",
    });
    expect(savedTarget(saved, "me/other")).toBeUndefined();
  });

  it("names missing scripts and keeps main without an answer", () => {
    expect(resolveTarget({ scripts: ["test"] }, undefined, {}).missingScripts).toEqual(["build", "lint"]);
    expect(resolveTarget({}, undefined, {}).values).toMatchObject({ defaultBranch: "main", buildCmd: "npm run build" });
  });
});

describe("package manager check", () => {
  it("is needed for pnpm and yarn only", () => {
    expect(packageManagerNeeded("pnpm install")).toBe("pnpm");
    expect(packageManagerNeeded("yarn")).toBe("yarn");
    expect(packageManagerNeeded("npm ci")).toBeUndefined();
  });

  it("hints at corepack", async () => {
    const r = await checkPackageManager(async () => ({ code: 1, stdout: "", stderr: "" }), "pnpm");
    expect(r).toMatchObject({ status: "fail", required: true, hint: "sudo corepack enable" });
  });
});

describe("setup with detection", () => {
  it("reads the new flags", () => {
    const a = parseArgs(["setup", "--branch", "x", "--install-cmd", "i", "--build-cmd", "b", "--test-cmd", "t", "--lint-cmd", "l"]);
    expect(a).toMatchObject({ branch: "x", installCmd: "i", buildCmd: "b", testCmd: "t", lintCmd: "l" });
  });

  it("--yes writes the config for a develop + pnpm repo", async () => {
    const r = await setup();
    expect(r.code).toBe(0);
    expect(r.out).toContain("detected: branch develop, pnpm");
    expect(r.target).toEqual({
      repo: "me/app",
      defaultBranch: "develop",
      installCmd: "pnpm install --frozen-lockfile --ignore-scripts",
      buildCmd: "npm run build",
      testCmd: "npm test",
      lintCmd: "npm run lint",
    });
  });

  it("keeps main and npm when the lookup fails", async () => {
    const good = github().fetch;
    const r = await setup({
      fetch: (url, init) => (init.headers?.Accept && url.endsWith("/contents") ? down(url, init) : good(url, init)),
    });
    expect(r.code).toBe(0);
    const offline = await setup({ fetch: async (url) => (url.includes("sonarcloud") ? response({ components: [{}] }) : response({ permissions: { push: true } })) });
    expect(offline.target).toMatchObject({ defaultBranch: "main", installCmd: "npm ci --ignore-scripts" });
    expect(offline.out).not.toContain("detected:");
  });

  it("flags win", async () => {
    const r = await setup({ args: ["--branch", "next", "--build-cmd", "make"], config: savedConfig("me/app") });
    expect(r.target).toMatchObject({ defaultBranch: "next", buildCmd: "make", installCmd: "my install" });
  });

  it("reuses the saved config for the same repo only", async () => {
    const same = await setup({ config: savedConfig("me/app") });
    expect(same.target).toMatchObject({ defaultBranch: "release", installCmd: "my install", lintCmd: "my lint" });
    const other = await setup({ config: savedConfig("me/other") });
    expect(other.target).toMatchObject({ defaultBranch: "develop", lintCmd: "npm run lint" });
  });

  it.each(["build", "lint"] as const)("stops in the questions step without a %s script", async (name) => {
    const scripts: Record<string, string> = { ...SCRIPTS };
    delete scripts[name];
    const r = await setup({ fetch: github({ scripts }).fetch });
    expect(r.code).toBe(EXIT_CONFIG);
    expect(r.out).toContain(`✗ package.json in me/app has no "${name}" script`);
    expect(r.out).not.toContain("[3/8]");
    expect(r.target).toBeUndefined();
  });

  it("says when pnpm is not on PATH", async () => {
    const r = await setup({ missingBinary: "pnpm" });
    expect(r.code).toBe(1);
    expect(r.out).toContain("sudo corepack enable");
    expect(r.out).not.toContain("[3/8]");
  });

  it("includes it in the machine check when the command is already known", async () => {
    const r = await setup({ missingBinary: "yarn", args: ["--install-cmd", "yarn install"] });
    expect(r.code).toBe(1);
    expect(r.out).toContain("sudo corepack enable");
    expect(r.out).not.toContain("[2/8]");
  });

  it("offers what was detected as the interactive defaults, with none for a missing script", async () => {
    const answers = [
      "me/app", "", "", "make", "", "", "o", "k", "", "", "", "", "", "m", "", "", "", "",
      "ghtok", "sontok", "p", "",
    ];
    const r = await setup({ answers, fetch: github({ scripts: { test: "t", lint: "l" } }).fetch });
    expect(r.code).toBe(0);
    expect(r.asked).toContain("Default branch [develop]");
    expect(r.asked).toContain("Build command []");
    expect(r.out).toContain('has no "build" script');
    expect(r.target).toMatchObject({ defaultBranch: "develop", buildCmd: "make" });
  });
});
