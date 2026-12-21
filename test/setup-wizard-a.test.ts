import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openLedger, closeLedger, createRun, recordEvent } from "../src/ledger/db.js";
import { runCli, parseArgs, type CliDeps, type CliIo } from "../src/setup/cli.js";
import {
  checkDisk,
  checkNode,
  checkWorkDir,
  parseVersion,
  runMachineChecks,
  versionAtLeast,
  type Exec,
  type ExecResult,
} from "../src/setup/checks.js";
import { checkConfig, checkDashboard, checkEnvKeys, presentEnvKeys, runDoctor } from "../src/setup/doctor.js";
import { readLastRun } from "../src/setup/ledger.js";
import { colorEnabled, createOutput } from "../src/setup/output.js";

const SENTINEL = "sentinel-secret-9f3a";
const GB = 1024 ** 3;

const okExec: Exec = async (cmd, args) => {
  if (cmd === "loginctl") return res(0, "Linger=yes\n");
  if (cmd === "systemctl" && args[1] === "is-enabled") return res(0, "enabled\n");
  if (cmd === "systemctl" && args[1] === "is-active") return res(0, "active\n");
  return res(0, `${cmd} 1.0\n`);
};

function res(code: number, stdout = ""): ExecResult {
  return { code, stdout, stderr: "" };
}

const validConfig = {
  target: {
    repo: "me/app",
    installCmd: "npm ci",
    buildCmd: "npm run build",
    testCmd: "npm test",
    lintCmd: "npm run lint",
  },
  sonar: { org: "o", targetProjectKey: "k" },
  tirion: { bin: "/usr/bin/tirion", profile: "p", model: "m" },
};

const goodEnvFile = `GITHUB_TOKEN=${SENTINEL}\nSONAR_TOKEN=${SENTINEL}\nAWS_PROFILE=${SENTINEL}\n`;

function makeDeps(over: Partial<CliDeps> = {}, files: Record<string, string> = {}): CliDeps {
  const all: Record<string, string> = {
    "/cfg.json": JSON.stringify(validConfig),
    "/.env": goodEnvFile,
    ...files,
  };
  return {
    exec: okExec,
    env: { USER: "me" },
    nodeVersion: "v22.19.0",
    minNode: ">=22.18",
    workDir: "/work",
    configPath: "/cfg.json",
    envPath: "/.env",
    dashboardPort: 8787,
    readFile: async (p) => {
      const v = all[p];
      if (v === undefined) throw new Error("ENOENT");
      return v;
    },
    fetch: async () => ({ ok: true, status: 200 }),
    lastRun: async () => ({
      runId: "r1",
      kind: "night",
      startedUtc: "2026-01-01T00:00:00Z",
      endedUtc: null,
      exitCode: 0,
    }),
    fs: { ensureWritable: async () => {}, freeBytes: async () => 10 * GB },
    ...over,
  };
}

function makeIo(over: Partial<CliIo> = {}): CliIo & { outText: () => string; errText: () => string } {
  let o = "";
  let e = "";
  return {
    out: (t) => (o += t),
    err: (t) => (e += t),
    isTTY: false,
    env: {},
    ...over,
    outText: () => o,
    errText: () => e,
  };
}

describe("versions", () => {
  it("parses and compares", () => {
    expect(parseVersion("v22.18.1")).toEqual([22, 18, 1]);
    expect(parseVersion("nope")).toEqual([]);
    expect(versionAtLeast("v22.18.0", ">=22.18")).toBe(true);
    expect(versionAtLeast("v22.17.9", ">=22.18")).toBe(false);
    expect(versionAtLeast("v23.0.0", ">=22.18")).toBe(true);
    expect(versionAtLeast("x", "22")).toBe(false);
  });
});

describe("machine checks", () => {
  it("all pass", async () => {
    const r = await runMachineChecks(makeDeps());
    expect(r.every((c) => c.status === "ok")).toBe(true);
  });

  it("node too old fails with hint", () => {
    const c = checkNode("v20.0.0", ">=22.18");
    expect(c.status).toBe("fail");
    expect(c.hint).toContain("22.18");
  });

  it.each([
    ["git", "fail"],
    ["gh", "warn"],
    ["tirion", "fail"],
    ["bwrap", "warn"],
  ])("missing %s gives %s with a hint", async (bin, status) => {
    const exec: Exec = async (cmd, args) => {
      if (cmd === bin) throw new Error("ENOENT");
      return okExec(cmd, args);
    };
    const r = await runMachineChecks(makeDeps({ exec }));
    const c = r.find((x) => x.id === bin);
    expect(c?.status).toBe(status);
    expect(c?.hint).toBeTruthy();
  });

  it("uses the given tirion binary", async () => {
    const seen: string[] = [];
    const exec: Exec = async (cmd, args) => {
      seen.push(cmd);
      return okExec(cmd, args);
    };
    await runMachineChecks(makeDeps({ exec, tirionBin: "/opt/tirion" }));
    expect(seen).toContain("/opt/tirion");
  });

  it("systemd and linger warn with a sudo hint", async () => {
    const exec: Exec = async (cmd) => (cmd === "systemctl" || cmd === "loginctl" ? res(1) : res(0, "x 1\n"));
    const r = await runMachineChecks(makeDeps({ exec }));
    expect(r.find((c) => c.id === "systemd")?.status).toBe("warn");
    const linger = r.find((c) => c.id === "linger");
    expect(linger?.status).toBe("warn");
    expect(linger?.hint).toBe("sudo loginctl enable-linger me");
  });

  it("work dir not writable fails", async () => {
    const c = await checkWorkDir(
      {
        ensureWritable: async () => {
          throw new Error("EACCES");
        },
        freeBytes: async () => 0,
      },
      "/w",
    );
    expect(c.status).toBe("fail");
    expect(c.hint).toContain("/w");
  });

  it("disk warns under 2 GB and when unreadable", async () => {
    const low = await checkDisk({ ensureWritable: async () => {}, freeBytes: async () => GB }, "/w");
    expect(low.status).toBe("warn");
    expect(low.hint).toBeTruthy();
    const bad = await checkDisk(
      {
        ensureWritable: async () => {},
        freeBytes: async () => {
          throw new Error("nope");
        },
      },
      "/w",
    );
    expect(bad.status).toBe("warn");
  });
});

describe("output", () => {
  it("colour only on a TTY without NO_COLOR", () => {
    expect(colorEnabled(true, {})).toBe(true);
    expect(colorEnabled(false, {})).toBe(false);
    expect(colorEnabled(true, { NO_COLOR: "1" })).toBe(false);
  });

  it("plain output has no escapes and no in-place line", () => {
    let t = "";
    const out = createOutput({ write: (s) => (t += s), isTTY: false, env: {} });
    out.header(1, 8, "Machine");
    out.checking("working");
    out.line("ok", "fine");
    out.line("fail", "bad", "do this");
    out.text("done");
    expect(t).not.toContain("\u001b");
    expect(t).toContain("[1/8] Machine");
    expect(t).toContain("✓ fine");
    expect(t).toContain("✗ bad");
    expect(t).toContain("fix: do this");
  });

  it("TTY output is coloured and checking is cleared", () => {
    let t = "";
    const out = createOutput({ write: (s) => (t += s), isTTY: true, env: {} });
    out.checking("working");
    out.line("warn", "hmm");
    expect(t).toContain("\u001b[33m!");
    expect(t).toContain("... working");
    expect(t).toContain("\r\u001b[2K");
  });
});

describe("env keys", () => {
  it("parses present keys without values", () => {
    expect(presentEnvKeys(`A=1\nexport B="x"\nC=\n# D=1\n E = 2\n`)).toEqual(["A", "B", "E"]);
  });

  it("reports missing keys by name", () => {
    const r = checkEnvKeys(["GITHUB_TOKEN"]);
    expect(r.find((c) => c.id === "env:SONAR_TOKEN")?.status).toBe("fail");
    expect(r.find((c) => c.id === "env:aws")?.detail).toContain("AWS_PROFILE");
    expect(r.find((c) => c.id === "env:DISCORD_WEBHOOK_URL")?.status).toBe("warn");
  });

  it("accepts an AWS key set", () => {
    const r = checkEnvKeys(["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_REGION"]);
    expect(r.find((c) => c.id === "env:aws")?.status).toBe("ok");
  });
});

describe("config and dashboard checks", () => {
  it("invalid and unreadable config fail", async () => {
    const bad = await checkConfig({ configPath: "/c", readFile: async () => "{}" });
    expect(bad.status).toBe("fail");
    const gone = await checkConfig({
      configPath: "/c",
      readFile: async () => {
        throw new Error("x");
      },
    });
    expect(gone.status).toBe("fail");
  });

  it("dashboard unreachable or non-ok warns", async () => {
    const down = await checkDashboard({
      dashboardPort: 1,
      fetch: async () => {
        throw new Error("refused");
      },
    });
    expect(down.status).toBe("warn");
    const sick = await checkDashboard({ dashboardPort: 1, fetch: async () => ({ ok: false, status: 500 }) });
    expect(sick.status).toBe("warn");
  });
});

describe("doctor", () => {
  it("passes and never prints secret values", async () => {
    const io = makeIo();
    const code = await runCli(["doctor"], io, makeDeps());
    expect(code).toBe(0);
    expect(io.outText()).not.toContain(SENTINEL);
    expect(io.outText()).toContain("GITHUB_TOKEN: present");
  });

  it("--json shape, no secrets, exit follows required checks", async () => {
    const io = makeIo();
    const code = await runCli(["doctor", "--json"], io, makeDeps());
    expect(code).toBe(0);
    expect(io.outText()).not.toContain(SENTINEL);
    const j = JSON.parse(io.outText()) as { ok: boolean; checks: { id: string; status: string }[] };
    expect(j.ok).toBe(true);
    for (const id of ["node", "config", "env:GITHUB_TOKEN", "dashboard", "last-run", "disk"]) {
      expect(j.checks.some((c) => c.id === id)).toBe(true);
    }
  });

  it("missing .env key is named and exit is 1", async () => {
    const io = makeIo();
    const deps = makeDeps({}, { "/.env": `GITHUB_TOKEN=${SENTINEL}\nAWS_PROFILE=p\n` });
    const code = await runCli(["doctor", "--json"], io, deps);
    expect(code).toBe(1);
    const j = JSON.parse(io.outText()) as { ok: boolean; checks: { id: string; status: string; detail: string }[] };
    expect(j.ok).toBe(false);
    expect(j.checks.find((c) => c.id === "env:SONAR_TOKEN")?.detail).toBe("missing");
    expect(io.outText()).not.toContain(SENTINEL);
  });

  it("unreadable .env fails; optional warnings do not", async () => {
    const r = await runDoctor(
      makeDeps(
        {
          fetch: async () => {
            throw new Error("down");
          },
          lastRun: async () => undefined,
          exec: async (cmd, args) => (cmd === "systemctl" && args[1] !== "show-environment" ? res(1, "") : okExec(cmd, args)),
        },
        { "/.env": "" },
      ),
    );
    expect(r.ok).toBe(false);
    const ok = await runDoctor(makeDeps({ fetch: async () => ({ ok: false, status: 503 }), lastRun: async () => undefined }));
    expect(ok.ok).toBe(true);
  });

  it("missing .env file is a required failure", async () => {
    const deps = makeDeps();
    const r = await runDoctor({
      ...deps,
      readFile: async (p) => {
        if (p === "/.env") throw new Error("ENOENT");
        return JSON.stringify(validConfig);
      },
    });
    expect(r.ok).toBe(false);
    expect(r.checks.some((c) => c.id === "env")).toBe(true);
  });

  it("last run warns on failing exit and on ledger errors", async () => {
    const bad = await runDoctor(
      makeDeps({
        lastRun: async () => ({ runId: "r", kind: "night", startedUtc: "t", endedUtc: null, exitCode: 3 }),
      }),
    );
    expect(bad.checks.find((c) => c.id === "last-run")?.detail).toContain("exit 3");
    const broken = await runDoctor(
      makeDeps({
        lastRun: async () => {
          throw new Error("locked");
        },
      }),
    );
    expect(broken.checks.find((c) => c.id === "last-run")?.status).toBe("warn");
  });

  it("runs the live validation hook", async () => {
    const r = await runDoctor(
      makeDeps({
        liveValidate: async (ctx) => [
          { id: "live", label: "live", status: "fail", detail: ctx.envKeys.join(","), required: true },
        ],
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.checks.find((c) => c.id === "live")?.detail).toContain("GITHUB_TOKEN");
  });
});

describe("cli", () => {
  it("help lists the subcommands", async () => {
    const io = makeIo();
    expect(await runCli(["help"], io, makeDeps())).toBe(0);
    expect(io.outText()).toMatch(/setup[\s\S]*doctor[\s\S]*help/);
    const none = makeIo();
    expect(await runCli([], none, makeDeps())).toBe(0);
  });

  it("unknown command prints usage on stderr", async () => {
    const io = makeIo();
    expect(await runCli(["bogus"], io, makeDeps())).toBe(64);
    expect(io.errText()).toContain("unknown command: bogus");
  });

  it("parseArgs reads flags", () => {
    expect(parseArgs(["doctor", "--json", "--tirion-bin", "/x"])).toEqual({
      command: "doctor",
      json: true,
      tirionBin: "/x",
    });
  });

  it("setup runs machine checks then reports next steps", async () => {
    const io = makeIo();
    expect(await runCli(["setup"], io, makeDeps())).toBe(0);
    expect(io.outText()).toContain("[1/8] Machine");
    expect(io.outText()).toContain("next steps not built yet");
  });

  it("setup stops on a failed required check", async () => {
    const io = makeIo();
    const code = await runCli(["setup", "--tirion-bin", "/nope"], io, makeDeps({
      exec: async (cmd, args) => {
        if (cmd === "/nope") throw new Error("ENOENT");
        return okExec(cmd, args);
      },
    }));
    expect(code).toBe(1);
    expect(io.outText()).toContain("✗");
    expect(io.outText()).not.toContain("next steps not built yet");
  });
});

describe("readLastRun", () => {
  it("returns undefined without a ledger, and the last run with its exit", () => {
    const dir = mkdtempSync(join(tmpdir(), "dc-ledger-"));
    const path = join(dir, "ledger.sqlite");
    expect(readLastRun(path)).toBeUndefined();
    const ledger = openLedger(path);
    closeLedger(ledger);
    expect(readLastRun(path)).toBeUndefined();
    const l = openLedger(path);
    createRun(l, "run-1", "night");
    recordEvent(l, { runId: "run-1", type: "process_exited", detail: { code: 75 } });
    closeLedger(l);
    expect(readLastRun(path)).toMatchObject({ runId: "run-1", kind: "night", exitCode: 75 });
  });
});
