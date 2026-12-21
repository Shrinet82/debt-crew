import { describe, expect, it } from "vitest";
import { configSchema } from "../src/config.js";
import { checkNode, minVersionOf, type Exec } from "../src/setup/checks.js";
import { runCli, type CliDeps, type CliIo } from "../src/setup/cli.js";
import {
  dryRunId,
  finishLines,
  formatIst,
  needsBuild,
  nextWindowStart,
  summaryBox,
  runSteps,
  type StepsContext,
  type StepsDeps,
} from "../src/setup/finish.js";
import { createOutput } from "../src/setup/output.js";
import type { LiveFetch, LiveResponse } from "../src/setup/secrets.js";
import type { WriteFs } from "../src/setup/write.js";
import type { WizardDeps } from "../src/setup/wizard.js";

const GB = 1024 ** 3;
const SENTINEL = "sentinel-token-c9";
const CONFIG = "/work/debt-crew.config.json";
const ENV = "/repo/.env";

type Call = { cmd: string; args: string[] };

function recorder(fail: (c: Call) => boolean = () => false) {
  const calls: Call[] = [];
  const exec: Exec = async (cmd, args) => {
    calls.push({ cmd, args });
    if (fail({ cmd, args })) return { code: 1, stdout: "", stderr: "boom" };
    if (cmd === "loginctl") return { code: 0, stdout: "Linger=no\n", stderr: "" };
    if (cmd === "git" && args.includes("get-url")) return { code: 0, stdout: "git@github.com:crewowner/debt-crew.git\n", stderr: "" };
    if (cmd === "which") return { code: 0, stdout: "/usr/bin/tirion\n", stderr: "" };
    return { code: 0, stdout: `${cmd} 1.0\n`, stderr: "" };
  };
  return { exec, calls };
}

function stepsDeps(over: Partial<StepsDeps> = {}) {
  const rec = recorder();
  const log = { prepared: 0, copied: 0 };
  const deps: StepsDeps = {
    exec: rec.exec,
    fs: {
      newestMtimeMs: async (dir) => (dir.endsWith("dist") ? 100 : 200),
      installUnitFiles: async () => {
        log.copied++;
        return "/home/me/.config/systemd/user";
      },
    },
    prepare: async () => {
      log.prepared++;
      return "abcdef0123";
    },
    countHandled: async () => 3,
    platform: "linux",
    hostname: "box",
    nodeBin: "/usr/bin/node",
    expectedRoot: "/repo",
    ...over,
  };
  return { deps, rec, log };
}

function config() {
  return configSchema.parse({
    workDir: "~/.debt-crew-work",
    target: { repo: "me/app", defaultBranch: "main", installCmd: "npm ci", buildCmd: "npm run build", testCmd: "npm test", lintCmd: "npm run lint" },
    sonar: { org: "o", targetProjectKey: "k" },
    window: { start: "23:30", drainBy: "06:25" },
    tirion: { bin: "/usr/bin/tirion", profile: "p", model: "m" },
    models: { agent: "a", chat: "c" },
  });
}

function ctxOf(over: Partial<StepsContext> = {}) {
  let text = "";
  const out = createOutput({ write: (t) => (text += t), isTTY: false, env: {} });
  const ctx: StepsContext = {
    out,
    env: { USER: "me" },
    repoRoot: "/repo",
    configPath: CONFIG,
    config: config(),
    values: { GITHUB_TOKEN: SENTINEL },
    skipDryRun: false,
    noSystemd: false,
    now: new Date("2026-01-02T03:04:05Z"),
    ...over,
  };
  return { ctx, text: () => text };
}

describe("pure helpers", () => {
  it("prints the node range once", () => {
    expect(minVersionOf(">=22.18")).toBe("22.18");
    const r = checkNode("v20.0.0", ">=22.18");
    expect(r.status).toBe("fail");
    expect(r.detail).toBe("v20.0.0 (need 22.18 or newer)");
    expect(r.detail).not.toContain(">=");
  });
  it("decides when to build", () => {
    expect(needsBuild(undefined, 1)).toBe(true);
    expect(needsBuild(100, 200)).toBe(true);
    expect(needsBuild(200, 100)).toBe(false);
    expect(needsBuild(200, undefined)).toBe(false);
  });
  it("finds the next window start in IST", () => {
    const next = nextWindowStart(new Date("2026-01-02T03:04:05Z"), "23:30");
    expect(formatIst(next)).toBe("2026-01-02 23:30 IST");
    const after = nextWindowStart(new Date("2026-01-02T20:00:00Z"), "23:30");
    expect(formatIst(after)).toBe("2026-01-04 23:30 IST".replace("04", "03"));
    expect(nextWindowStart(new Date("2026-01-02T03:04:05Z"), "bad").getTime()).toBeGreaterThan(0);
  });
  it("builds the dry run id and the box", () => {
    expect(dryRunId(new Date("2026-01-02T03:04:05Z"))).toBe("demo-setup-dryrun-20260102030405");
    const box = summaryBox(["ab", "abcd"]);
    expect(box.split("\n")).toEqual(["+------+", "| ab   |", "| abcd |", "+------+"]);
  });
});

describe("prepare", () => {
  it("builds when dist is stale, then prepares once", async () => {
    const { deps, rec, log } = stepsDeps();
    const { ctx, text } = ctxOf();
    const code = await runSteps(deps, { ...ctx, skipDryRun: true, noSystemd: true });
    expect(code).toBe(0);
    expect(rec.calls.filter((c) => c.cmd === "npm" && c.args.join(" ") === "run build")).toHaveLength(1);
    expect(log.prepared).toBe(1);
    expect(text()).toContain("me/app cloned and installed at abcdef0");
  });
  it("skips the build when dist is fresh", async () => {
    const { deps, rec } = stepsDeps({
      fs: { newestMtimeMs: async (d) => (d.endsWith("dist") ? 300 : 200), installUnitFiles: async () => "" },
    });
    const { ctx } = ctxOf({ skipDryRun: true, noSystemd: true });
    await runSteps(deps, ctx);
    expect(rec.calls.some((c) => c.cmd === "npm")).toBe(false);
  });
  it("stops when the build or the prepare fails, without leaking the token", async () => {
    const bad = recorder((c) => c.cmd === "npm");
    const a = stepsDeps({ exec: bad.exec });
    const ca = ctxOf();
    expect(await runSteps(a.deps, ca.ctx)).toBe(1);
    expect(ca.text()).toContain("build failed");
    expect(a.log.prepared).toBe(0);
    const b = stepsDeps({
      prepare: async () => {
        throw new Error(`clone failed for ${SENTINEL}`);
      },
    });
    const cb = ctxOf();
    expect(await runSteps(b.deps, cb.ctx)).toBe(1);
    expect(cb.text()).toContain("prepare failed");
    expect(cb.text()).not.toContain(SENTINEL);
  });
});

describe("dry run", () => {
  it("reports success with the handled count", async () => {
    const { deps, rec } = stepsDeps();
    const { ctx, text } = ctxOf({ noSystemd: true });
    expect(await runSteps(deps, ctx)).toBe(0);
    const run = rec.calls.find((c) => c.args.includes("--run-id"));
    expect(run?.args).toContain("demo-setup-dryrun-20260102030405");
    expect(text()).toContain("dry run ok: 3 items handled");
  });
  it("reports a failure and a skip", async () => {
    const bad = recorder((c) => c.args.includes("--run-id"));
    const a = stepsDeps({ exec: bad.exec });
    const ca = ctxOf({ noSystemd: true });
    expect(await runSteps(a.deps, ca.ctx)).toBe(1);
    expect(ca.text()).toContain("dry run failed");
    const b = stepsDeps();
    const cb = ctxOf({ noSystemd: true, skipDryRun: true });
    expect(await runSteps(b.deps, cb.ctx)).toBe(0);
    expect(cb.text()).toContain("dry run skipped");
  });
  it("still passes when the count cannot be read", async () => {
    const { deps } = stepsDeps({
      countHandled: async () => {
        throw new Error("no ledger");
      },
    });
    const { ctx, text } = ctxOf({ noSystemd: true });
    expect(await runSteps(deps, ctx)).toBe(0);
    expect(text()).toContain("dry run ok: 0 items handled");
  });
});

describe("systemd and finish", () => {
  it("installs and enables the units", async () => {
    const { deps, rec, log } = stepsDeps({ expectedRoot: "/elsewhere" });
    const { ctx, text } = ctxOf({ skipDryRun: true });
    expect(await runSteps(deps, ctx)).toBe(0);
    const sys = rec.calls.filter((c) => c.cmd === "systemctl").map((c) => c.args.join(" "));
    expect(sys).toEqual([
      "--user show-environment",
      "--user daemon-reload",
      "--user enable --now debt-crew-night.timer",
      "--user enable --now debt-crew-report.timer",
      "--user enable --now debt-crew-dashboard.service",
    ]);
    expect(log.copied).toBe(1);
    expect(text()).toContain("sudo loginctl enable-linger me");
    expect(text()).toContain("the units expect the repo at /elsewhere");
  });
  it("skips with --no-systemd", async () => {
    const { deps, rec } = stepsDeps();
    const { ctx, text } = ctxOf({ skipDryRun: true, noSystemd: true });
    await runSteps(deps, ctx);
    expect(rec.calls.some((c) => c.cmd === "systemctl")).toBe(false);
    expect(text()).toContain("systemd skipped");
  });
  it("skips without a user manager, on a refusal, and reports failures", async () => {
    const none = recorder((c) => c.args.includes("show-environment"));
    const a = stepsDeps({ exec: none.exec });
    const ca = ctxOf({ skipDryRun: true });
    expect(await runSteps(a.deps, ca.ctx)).toBe(0);
    expect(ca.text()).toContain("no systemd user manager");

    const b = stepsDeps();
    const cb = ctxOf({
      skipDryRun: true,
      prompter: { ask: async () => "", askSecret: async () => "", confirm: async () => false, close: () => {} },
    });
    await runSteps(b.deps, cb.ctx);
    expect(b.log.copied).toBe(0);
    expect(cb.text()).toContain("units not installed");

    const failing = recorder((c) => c.args.includes("daemon-reload"));
    const c = stepsDeps({ exec: failing.exec });
    const cc = ctxOf({ skipDryRun: true });
    await runSteps(c.deps, cc.ctx);
    expect(cc.text()).toContain("daemon-reload failed");

    const enableFail = recorder((x) => x.args.includes("enable"));
    const d = stepsDeps({ exec: enableFail.exec });
    const cd = ctxOf({ skipDryRun: true });
    await runSteps(d.deps, cd.ctx);
    expect(cd.text()).toContain("debt-crew-night.timer not enabled");

    const e = stepsDeps({
      fs: {
        newestMtimeMs: async () => 1,
        installUnitFiles: async () => {
          throw new Error("denied");
        },
      },
    });
    const ce = ctxOf({ skipDryRun: true });
    await runSteps(e.deps, ce.ctx);
    expect(ce.text()).toContain("cannot copy the unit files: denied");
  });
  it("finish box has the tunnel and the window", async () => {
    const { deps } = stepsDeps();
    const { ctx, text } = ctxOf({ skipDryRun: true, noSystemd: true });
    await runSteps(deps, ctx);
    expect(text()).toContain("ssh -L 8787:localhost:8787 box");
    expect(text()).toContain("http://localhost:8787");
    expect(text()).toContain("Next night window starts: 2026-01-02 23:30 IST");
    expect(text()).toContain("npx debt-crew doctor");
    expect(finishLines("h", new Date(0)).join("\n")).toContain("ssh -L 8787:localhost:8787 h");
  });
});

function memFs(): { fs: WriteFs; files: Map<string, string> } {
  const files = new Map<string, string>([["/repo/.gitignore", ".env\n"]]);
  return {
    files,
    fs: {
      readText: async (p) => files.get(p),
      writeText: async (p, t) => {
        files.set(p, t);
      },
      mkdirp: async () => {},
    },
  };
}

function json(body: unknown): LiveResponse {
  return { ok: true, status: 200, json: async () => body };
}

function cliDeps(exec: Exec, wizard: WizardDeps, node = "v22.19.0"): CliDeps {
  return {
    wizard,
    exec,
    env: { USER: "me" },
    nodeVersion: node,
    minNode: ">=22.18",
    workDir: "/work",
    configPath: CONFIG,
    envPath: ENV,
    dashboardPort: 8787,
    readFile: async () => {
      throw new Error("ENOENT");
    },
    fetch: async () => ({ ok: true, status: 200 }),
    lastRun: async () => undefined,
    fs: { ensureWritable: async () => {}, freeBytes: async () => 10 * GB },
  };
}

function io(): CliIo & { text: () => string } {
  let o = "";
  return { out: (t) => (o += t), err: (t) => (o += t), isTTY: false, env: { GITHUB_TOKEN: SENTINEL, SONAR_TOKEN: "s-tok", AWS_PROFILE: "p" }, text: () => o };
}

describe("cli", () => {
  it("exits 1 and skips the questions when a required check fails", async () => {
    const { fs } = memFs();
    const rec = recorder((c) => c.cmd === "git" && c.args[0] === "--version");
    let prompted = false;
    const wizard: WizardDeps = {
      exec: rec.exec,
      prompter: () => {
        prompted = true;
        throw new Error("no questions expected");
      },
      live: { fetch: (async () => json({})) as LiveFetch, bedrock: async () => {} },
      fs,
      repoRoot: "/repo",
      configPath: CONFIG,
      configDir: "/work",
      envPath: ENV,
      gitignorePath: "/repo/.gitignore",
      now: () => new Date(),
    };
    const o = io();
    expect(await runCli(["setup"], o, cliDeps(rec.exec, wizard))).toBe(1);
    expect(prompted).toBe(false);
    expect(o.text()).not.toContain("[2/8]");
    const d = io();
    expect(await runCli(["doctor"], d, cliDeps(rec.exec, wizard, "v18.0.0"))).toBe(1);
    expect(d.text()).toContain("need 22.18 or newer");
    expect(d.text()).not.toContain(">=22.18");
  });

  it("runs all eight steps with setup --yes", async () => {
    const { fs, files } = memFs();
    const rec = recorder();
    const { deps: steps } = stepsDeps({ exec: rec.exec });
    const wizard: WizardDeps = {
      exec: rec.exec,
      prompter: () => {
        throw new Error("no questions expected");
      },
      live: {
        fetch: (async (url: string) =>
          url.includes("sonarcloud") ? json({ components: [{ key: "k" }] }) : json({ permissions: { push: true } })) as LiveFetch,
        bedrock: async () => {},
      },
      fs,
      repoRoot: "/repo",
      configPath: CONFIG,
      configDir: "/work",
      envPath: ENV,
      gitignorePath: "/repo/.gitignore",
      now: () => new Date("2026-01-02T03:04:05Z"),
      steps,
    };
    const o = io();
    const code = await runCli(
      ["setup", "--yes", "--repo", "me/app", "--sonar-org", "o", "--sonar-project", "k", "--tirion-model", "m", "--tirion-bin", "/usr/bin/tirion"],
      o,
      cliDeps(rec.exec, wizard),
    );
    expect(code).toBe(0);
    for (let n = 1; n <= 8; n++) expect(o.text()).toContain(`[${n}/8]`);
    expect(o.text()).toContain("dry run ok: 3 items handled");
    expect(o.text()).toContain("ssh -L 8787:localhost:8787 box");
    expect(o.text()).not.toContain(SENTINEL);
    expect(files.has(CONFIG)).toBe(true);
  });
});
