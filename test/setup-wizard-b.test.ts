import { PassThrough, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { configSchema, EXIT_CONFIG } from "../src/config.js";
import type { Exec } from "../src/setup/checks.js";
import { parseArgs, runCli, type CliDeps, type CliIo } from "../src/setup/cli.js";
import { createPrompter, parseYesNo, type Prompter } from "../src/setup/prompts.js";
import {
  askQuestions,
  buildConfig,
  defaultsFrom,
  parseWindow,
  repoFromRemote,
  validateConfig,
} from "../src/setup/questions.js";
import {
  checkDiscordShape,
  parseEnv,
  validateLive,
  type LiveDeps,
  type LiveFetch,
  type LiveResponse,
} from "../src/setup/secrets.js";
import { diffConfig, envIgnored, renderEnv, stamp, writeFiles, type WriteFs } from "../src/setup/write.js";
import { answersFromFlags, secretsFromEnv, type WizardDeps } from "../src/setup/wizard.js";

const SENTINEL = "sentinel-token-7c1d";
const SENTINEL2 = "sentinel-sonar-42ab";
const GB = 1024 ** 3;
const CONFIG = "/work/debt-crew.config.json";
const ENV = "/repo/.env";
const GITIGNORE = "/repo/.gitignore";

const okExec: Exec = async (cmd, args) => {
  if (cmd === "git" && args.includes("get-url")) return { code: 0, stdout: "git@github.com:crewowner/debt-crew.git\n", stderr: "" };
  if (cmd === "which") return { code: 0, stdout: "/usr/bin/tirion\n", stderr: "" };
  if (cmd === "loginctl") return { code: 0, stdout: "Linger=yes\n", stderr: "" };
  return { code: 0, stdout: `${cmd} 1.0\n`, stderr: "" };
};

function memFs(initial: Record<string, string> = { [GITIGNORE]: ".env\nnode_modules/\n" }) {
  const files = new Map<string, { text: string; mode: number }>(
    Object.entries(initial).map(([k, v]) => [k, { text: v, mode: 0o644 }]),
  );
  const fs: WriteFs = {
    readText: async (p) => files.get(p)?.text,
    writeText: async (p, text, mode) => {
      files.set(p, { text, mode });
    },
    mkdirp: async () => {},
  };
  return { fs, files };
}

function json(body: unknown, status = 200): LiveResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function goodFetch(over: Record<string, () => LiveResponse> = {}): LiveFetch {
  return async (url) => {
    for (const [prefix, make] of Object.entries(over)) if (url.startsWith(prefix)) return make();
    if (url.includes("api.github.com/repos/")) return json({ permissions: { push: true } });
    if (url.includes("sonarcloud.io/api/projects/search")) return json({ components: [{ key: "k" }] });
    return json({}, 404);
  };
}

function liveDeps(fetch: LiveFetch = goodFetch(), bedrock: LiveDeps["bedrock"] = async () => {}): LiveDeps {
  return { fetch, bedrock, timeoutMs: 200 };
}

function scripted(answers: string[]): Prompter & { asked: string[]; left: () => number } {
  const queue = [...answers];
  const asked: string[] = [];
  const next = (q: string): string => {
    asked.push(q);
    const v = queue.shift();
    if (v === undefined) throw new Error(`script ran out at: ${q}`);
    return v;
  };
  return {
    asked,
    left: () => queue.length,
    ask: async (q, fb) => {
      const v = next(q);
      return v === "" ? (fb ?? "") : v;
    },
    askSecret: async (q) => next(q),
    confirm: async (q, fb) => {
      const v = next(q);
      return v === "" ? fb : v === "y";
    },
    close: () => {},
  };
}

const FULL = [
  "me/app", // repo
  "", // branch
  "", // install
  "", // build
  "", // test
  "", // lint
  "myorg", // sonar org
  "mykey", // sonar key
  "", // start
  "", // drain
  "", // runs
  "", // tirion bin (detected)
  "", // profile
  "model-x", // tirion model
  "", // agent model
  "", // chat model
  "", // crew repo (from git remote)
  "", // mention (owner of crew repo)
];
const SECRETS = [SENTINEL, SENTINEL2, "myprofile", ""];

function makeWizard(fs: WriteFs, over: Partial<WizardDeps> = {}, prompter?: Prompter): WizardDeps {
  return {
    exec: okExec,
    prompter: () => prompter ?? scripted([]),
    live: liveDeps(),
    fs,
    repoRoot: "/repo",
    configPath: CONFIG,
    configDir: "/work",
    envPath: ENV,
    gitignorePath: GITIGNORE,
    now: () => new Date("2026-01-02T03:04:05Z"),
    ...over,
  };
}

function makeDeps(wizard: WizardDeps): CliDeps {
  return {
    wizard,
    exec: okExec,
    env: { USER: "me" },
    nodeVersion: "v22.19.0",
    minNode: ">=22.18",
    workDir: "/work",
    configPath: CONFIG,
    envPath: ENV,
    dashboardPort: 8787,
    readFile: async (p) => {
      const t = await wizard.fs.readText(p);
      if (t === undefined) throw new Error("ENOENT");
      return t;
    },
    fetch: async () => ({ ok: true, status: 200 }),
    lastRun: async () => undefined,
    fs: { ensureWritable: async () => {}, freeBytes: async () => 10 * GB },
  };
}

function makeIo(env: Record<string, string | undefined> = {}): CliIo & { text: () => string } {
  let o = "";
  let e = "";
  return { out: (t) => (o += t), err: (t) => (e += t), isTTY: false, env, text: () => o + e };
}

const YES_FLAGS = [
  "--yes",
  "--repo",
  "me/app",
  "--sonar-org",
  "myorg",
  "--sonar-project",
  "mykey",
  "--window",
  "22:00-05:30",
  "--runs",
  "7",
  "--tirion-model",
  "model-x",
];
const YES_ENV = { GITHUB_TOKEN: SENTINEL, SONAR_TOKEN: SENTINEL2, AWS_PROFILE: "p" };

describe("interactive setup", () => {
  it("writes a valid config and a 0600 .env, with no secret in the output", async () => {
    const { fs, files } = memFs();
    const p = scripted([...FULL, ...SECRETS]);
    const io = makeIo();
    const code = await runCli(["setup"], io, makeDeps(makeWizard(fs, {}, p)));
    expect(code).toBe(0);
    const cfg = JSON.parse(files.get(CONFIG)?.text ?? "{}") as unknown;
    const parsed = configSchema.safeParse(cfg);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.target.repo).toBe("me/app");
      expect(parsed.data.tirion.bin).toBe("/usr/bin/tirion");
      expect(parsed.data.notify?.githubIssue).toEqual({ repo: "crewowner/debt-crew", mention: "crewowner", label: "night-report" });
    }
    expect(files.get(ENV)?.mode).toBe(0o600);
    expect(files.get(ENV)?.text).toContain(`GITHUB_TOKEN=${SENTINEL}`);
    expect(io.text()).not.toContain(SENTINEL);
    expect(io.text()).not.toContain(SENTINEL2);
    expect(p.asked.join("\n")).not.toContain(SENTINEL);
    expect(io.text()).toContain("steps 5 to 8 not built yet");
    expect(p.left()).toBe(0);
  });

  it("a re-run uses the saved values as defaults and backs up the .env", async () => {
    const { fs, files } = memFs();
    await runCli(["setup"], makeIo(), makeDeps(makeWizard(fs, {}, scripted([...FULL, ...SECRETS]))));
    const firstConfig = files.get(CONFIG)?.text;
    const p = scripted([...Array<string>(18).fill(""), "", "", "", ""]);
    const io = makeIo();
    const code = await runCli(["setup"], io, makeDeps(makeWizard(fs, {}, p)));
    expect(code).toBe(0);
    expect(files.get(CONFIG)?.text).toBe(firstConfig);
    expect(io.text()).toContain("config unchanged");
    expect(files.get(ENV)?.text).toContain(`SONAR_TOKEN=${SENTINEL2}`);
    const backups = [...files.keys()].filter((k) => k.includes(".env.bak-"));
    expect(backups).toHaveLength(1);
    expect(files.get(backups[0] as string)?.mode).toBe(0o600);
  });

  it("asks before overwriting a changed config and keeps it on no", async () => {
    const { fs, files } = memFs();
    await runCli(["setup"], makeIo(), makeDeps(makeWizard(fs, {}, scripted([...FULL, ...SECRETS]))));
    const before = files.get(CONFIG)?.text;
    const changed = [...FULL];
    changed[0] = "";
    changed[6] = "";
    changed[7] = "";
    changed[13] = "";
    changed[10] = "3";
    const p = scripted([...changed, "", "", "", "", "n"]);
    const io = makeIo();
    expect(await runCli(["setup"], io, makeDeps(makeWizard(fs, {}, p)))).toBe(0);
    expect(io.text()).toContain("~ tirion.runsPerNight: 15 -> 3");
    expect(files.get(CONFIG)?.text).toBe(before);
    expect(io.text()).toContain("config left as it was");
  });

  it("re-asks an invalid answer", async () => {
    const p = scripted(["bad", "me/app", ...FULL.slice(1)]);
    const answers = await askQuestions(p, defaultsFrom(undefined, { crewRepo: "o/c", tirionBin: "/t" }), () => {});
    expect(answers.repo).toBe("me/app");
    await expect(askQuestions(scripted(Array(5).fill("bad")), {}, () => {})).rejects.toThrow(/no valid answer/);
  });

  it.each([
    ["github without push", { "https://api.github.com/repos/me/app": () => json({ permissions: { push: false } }) }, "no push permission"],
    ["missing sonar project", { "https://sonarcloud.io": () => json({ components: [] }) }, "not found"],
  ])("%s gives a failure with a hint and no .env", async (_n, over, text) => {
    const { fs, files } = memFs();
    const io = makeIo();
    const code = await runCli(
      ["setup"],
      io,
      makeDeps(makeWizard(fs, { live: liveDeps(goodFetch(over)) }, scripted([...FULL, ...SECRETS]))),
    );
    expect(code).toBe(1);
    expect(io.text()).toContain("✗");
    expect(io.text()).toContain(text);
    expect(io.text()).toContain("fix:");
    expect(files.has(ENV)).toBe(false);
    expect(files.has(CONFIG)).toBe(false);
    expect(io.text()).not.toContain(SENTINEL);
  });

  it("a failing Bedrock call fails, redacted, with no .env", async () => {
    const { fs, files } = memFs();
    const io = makeIo();
    const bedrock: LiveDeps["bedrock"] = async () => {
      throw new Error(`denied for ${SENTINEL}`);
    };
    const code = await runCli(
      ["setup"],
      io,
      makeDeps(makeWizard(fs, { live: liveDeps(goodFetch(), bedrock) }, scripted([...FULL, ...SECRETS]))),
    );
    expect(code).toBe(1);
    expect(io.text()).toContain("Bedrock");
    expect(io.text()).toContain("fix:");
    expect(io.text()).not.toContain(SENTINEL);
    expect(files.has(ENV)).toBe(false);
  });

  it("a .env missing from .gitignore refuses to continue", async () => {
    const { fs, files } = memFs({ [GITIGNORE]: "node_modules/\n" });
    const io = makeIo();
    const code = await runCli(["setup"], io, makeDeps(makeWizard(fs, {}, scripted([...FULL, ...SECRETS]))));
    expect(code).toBe(1);
    expect(io.text()).toContain(".gitignore");
    expect(files.has(ENV)).toBe(false);
    expect(files.has(CONFIG)).toBe(false);
  });

  it("an unexpected error is reported without secrets", async () => {
    const { fs } = memFs();
    const boom: WriteFs = {
      ...fs,
      writeText: async () => {
        throw new Error(`disk said ${SENTINEL}`);
      },
    };
    const io = makeIo();
    const code = await runCli(["setup"], io, makeDeps(makeWizard(boom, {}, scripted([...FULL, ...SECRETS]))));
    expect(code).toBe(1);
    expect(io.text()).not.toContain(SENTINEL);
    expect(io.text()).toContain("[redacted]");
  });
});

describe("setup --yes", () => {
  it("lists what is missing and exits EXIT_CONFIG", async () => {
    const { fs } = memFs();
    const io = makeIo({});
    const code = await runCli(["setup", "--yes"], io, makeDeps(makeWizard(fs, { exec: async () => ({ code: 1, stdout: "", stderr: "" }) })));
    expect(code).toBe(EXIT_CONFIG);
    for (const m of ["--repo", "--sonar-org", "--sonar-project", "--tirion-bin", "--tirion-model", "--crew-repo"]) {
      expect(io.text()).toContain(m);
    }
  });

  it("lists missing secrets by name", async () => {
    const { fs, files } = memFs();
    const io = makeIo({ GITHUB_TOKEN: SENTINEL });
    const code = await runCli(["setup", ...YES_FLAGS], io, makeDeps(makeWizard(fs)));
    expect(code).toBe(EXIT_CONFIG);
    expect(io.text()).toContain("SONAR_TOKEN");
    expect(io.text()).toContain("AWS_PROFILE");
    expect(io.text()).not.toContain(SENTINEL);
    expect(files.has(ENV)).toBe(false);
  });

  it("completes with every flag and the secrets in the environment", async () => {
    const { fs, files } = memFs();
    const io = makeIo(YES_ENV);
    const code = await runCli(["setup", ...YES_FLAGS], io, makeDeps(makeWizard(fs)));
    expect(code).toBe(0);
    const cfg = configSchema.parse(JSON.parse(files.get(CONFIG)?.text ?? "{}"));
    expect(cfg.window).toEqual({ start: "22:00", drainBy: "05:30" });
    expect(cfg.tirion.runsPerNight).toBe(7);
    expect(files.get(ENV)?.mode).toBe(0o600);
    expect(io.text()).not.toContain(SENTINEL);
  });

  it("rejects a bad window and run count", () => {
    const r = answersFromFlags({ yes: true, window: "nonsense", runs: "x" }, {});
    expect(r.missing.join("\n")).toContain("--window");
    expect(r.missing.join("\n")).toContain("--runs");
  });

  it("falls back to saved .env values and accepts an AWS key set", () => {
    const s = secretsFromEnv(
      { AWS_ACCESS_KEY_ID: "a", AWS_SECRET_ACCESS_KEY: "b", AWS_REGION: "r" },
      { GITHUB_TOKEN: "g", SONAR_TOKEN: "s" },
    );
    expect(s.missing).toEqual([]);
  });
});

describe("doctor --live", () => {
  it("runs the validations", async () => {
    const { fs } = memFs({
      [GITIGNORE]: ".env\n",
      [ENV]: `GITHUB_TOKEN=${SENTINEL}\nSONAR_TOKEN=${SENTINEL2}\nAWS_PROFILE=p\n`,
    });
    const first = makeIo(YES_ENV);
    await runCli(["setup", ...YES_FLAGS], first, makeDeps(makeWizard(fs)));
    const seen: string[] = [];
    const wiz = makeWizard(fs, {
      live: liveDeps(async (url, init) => {
        seen.push(url);
        return goodFetch()(url, init);
      }),
    });
    const io = makeIo();
    const code = await runCli(["doctor", "--live", "--json"], io, makeDeps(wiz));
    const j = JSON.parse(io.text()) as { checks: { id: string; status: string }[] };
    expect(j.checks.some((c) => c.id === "live:sonar" && c.status === "ok")).toBe(true);
    expect(j.checks.some((c) => c.id === "live:bedrock")).toBe(true);
    expect(seen.length).toBeGreaterThan(0);
    expect(io.text()).not.toContain(SENTINEL);
    expect(code).toBe(0);
  });

  it("without a valid config the live step fails", async () => {
    const { fs } = memFs();
    const io = makeIo();
    const code = await runCli(["doctor", "--live", "--json"], io, makeDeps(makeWizard(fs)));
    expect(code).toBe(1);
    expect(io.text()).toContain("skipped");
  });

  it("a validator crash is reported without secrets", async () => {
    const { fs } = memFs({ [GITIGNORE]: ".env\n", [ENV]: `GITHUB_TOKEN=${SENTINEL}\n` });
    await runCli(["setup", ...YES_FLAGS], makeIo(YES_ENV), makeDeps(makeWizard(fs)));
    const boom: LiveFetch = async () => {
      throw new Error(`net down ${SENTINEL}`);
    };
    const io = makeIo();
    await runCli(["doctor", "--live", "--json"], io, makeDeps(makeWizard(fs, { live: liveDeps(boom) })));
    expect(io.text()).not.toContain(SENTINEL);
    expect(io.text()).toContain("could not check");
  });
});

describe("live validation", () => {
  const target = { repo: "me/app", crewRepo: "o/c", sonarOrg: "org", sonarProject: "k", agentModel: "bedrock:m" };
  const values = { GITHUB_TOKEN: SENTINEL, SONAR_TOKEN: SENTINEL2 };

  it("passes when everything answers", async () => {
    const r = await validateLive(liveDeps(), values, target);
    expect(r.filter((c) => c.status === "fail")).toEqual([]);
  });

  it("maps 401, 404 and 500 to failures with hints", async () => {
    for (const status of [401, 404, 500]) {
      const r = await validateLive(liveDeps(async () => json({}, status)), values, target);
      const gh = r.find((c) => c.id === "live:github-target");
      const sonar = r.find((c) => c.id === "live:sonar");
      expect(gh?.status).toBe("fail");
      expect(gh?.hint).toBeTruthy();
      expect(sonar?.status).toBe("fail");
      expect(sonar?.hint).toBeTruthy();
    }
  });

  it("times out a slow call", async () => {
    const slow: LiveFetch = (_u, init) =>
      new Promise((_res, rej) => {
        init.signal?.addEventListener("abort", () => rej(new Error("aborted")));
      });
    const r = await validateLive({ ...liveDeps(slow), timeoutMs: 20 }, values, { ...target, crewRepo: undefined });
    expect(r.find((c) => c.id === "live:sonar")?.detail).toContain("timed out");
    expect(r.some((c) => c.id === "live:github-crew")).toBe(false);
  });

  it("checks the Discord URL shape only", () => {
    expect(checkDiscordShape(undefined).status).toBe("warn");
    expect(checkDiscordShape("https://discord.com/api/webhooks/123/abc-DEF_1").status).toBe("ok");
    expect(checkDiscordShape("https://example.com/hook").status).toBe("fail");
  });
});

describe("write helpers", () => {
  it("renders an env file, keeping unrelated lines and quoting odd values", () => {
    const text = renderEnv("# note\nOTHER=1\nGITHUB_TOKEN=old\n", { GITHUB_TOKEN: "new", DISCORD_WEBHOOK_URL: "a b" });
    expect(text).toBe('# note\nOTHER=1\nGITHUB_TOKEN=new\nDISCORD_WEBHOOK_URL="a b"\n');
    expect(parseEnv(text).OTHER).toBe("1");
    expect(renderEnv("GITHUB_TOKEN=keep\n", {})).toBe("GITHUB_TOKEN=keep\n");
  });

  it("recognises gitignore forms", () => {
    expect(envIgnored(".env")).toBe(true);
    expect(envIgnored("/.env\n")).toBe(true);
    expect(envIgnored("# .env\nenv")).toBe(false);
  });

  it("diffs configs", () => {
    const d = diffConfig({ a: 1, b: { c: 2 }, gone: 1 }, { a: 1, b: { c: 3 }, fresh: 1 });
    expect(d).toEqual({ added: ["fresh"], removed: ["gone"], changed: ["b.c: 2 -> 3"] });
  });

  it("stamps a compact time", () => {
    expect(stamp(new Date("2026-01-02T03:04:05.678Z"))).toBe("20260102T030405Z");
  });

  it("does not write a config when told not to, and refuses without .gitignore", async () => {
    const { fs, files } = memFs();
    const paths = { configPath: CONFIG, configDir: "/work", envPath: ENV, gitignorePath: GITIGNORE };
    const r = await writeFiles(fs, paths, { configText: "{}", envValues: { GITHUB_TOKEN: "x" } }, { writeConfig: false, now: new Date() });
    expect(r).toMatchObject({ ok: true, configWritten: false });
    expect(files.has(CONFIG)).toBe(false);
    const none = memFs({});
    const refused = await writeFiles(none.fs, paths, { configText: "{}", envValues: {} }, { writeConfig: true, now: new Date() });
    expect(refused.ok).toBe(false);
  });
});

describe("questions helpers", () => {
  it("parses remotes and windows", () => {
    expect(repoFromRemote("https://github.com/a/b.git")).toBe("a/b");
    expect(repoFromRemote("git@github.com:a/b")).toBe("a/b");
    expect(repoFromRemote("https://example.com/a/b")).toBeUndefined();
    expect(parseWindow("23:30-06:25")).toEqual({ start: "23:30", drainBy: "06:25" });
    expect(parseWindow("25:00-06:25")).toBeUndefined();
  });

  it("keeps unknown config fields and validates", () => {
    const answers = {
      repo: "a/b", defaultBranch: "main", installCmd: "i", buildCmd: "b", testCmd: "t", lintCmd: "l",
      sonarOrg: "o", sonarProject: "k", windowStart: "23:30", drainBy: "06:25", runsPerNight: 3,
      tirionBin: "/t", tirionProfile: "p", tirionModel: "m", agentModel: "x", chatModel: "y", crewRepo: "c/d", mention: "c",
    };
    const built = buildConfig(answers, { limits: { maxFiles: 9 }, workDir: "/w" });
    const v = validateConfig(built);
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.config.limits.maxFiles).toBe(9);
    expect(validateConfig({}).ok).toBe(false);
    expect(buildConfig(answers)).toBeTruthy();
  });
});

describe("parseArgs and prompter", () => {
  it("reads setup flags", () => {
    const a = parseArgs(["setup", "--yes", "--repo", "a/b", "--no-systemd", "--skip-dry-run", "--live"]);
    expect(a).toMatchObject({ command: "setup", yes: true, repo: "a/b", noSystemd: true, skipDryRun: true, live: true });
  });

  it("parses yes/no", () => {
    expect(parseYesNo("", true)).toBe(true);
    expect(parseYesNo("N", true)).toBe(false);
    expect(parseYesNo("yes", false)).toBe(true);
    expect(parseYesNo("maybe", false)).toBeUndefined();
  });

  it("reads answers and hides a secret", async () => {
    const input = new PassThrough();
    let shown = "";
    const output = new Writable({
      write(chunk, _e, done) {
        shown += String(chunk);
        done();
      },
    });
    const p = createPrompter(input, output);
    input.write("hello\n");
    expect(await p.ask("Name", "dflt")).toBe("hello");
    input.write("\n");
    expect(await p.ask("Name", "dflt")).toBe("dflt");
    input.write(`${SENTINEL}\n`);
    expect(await p.askSecret("Token")).toBe(SENTINEL);
    input.write("maybe\ny\n");
    expect(await p.confirm("Go?", false)).toBe(true);
    input.write("a\nb\nc\n");
    expect(await p.confirm("Go?", true)).toBe(true);
    p.close();
    expect(shown).toContain("Token (input hidden)");
    expect(shown).not.toContain(SENTINEL);
  });
});
