import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildTirionArgs, parseTirionResult, runTirion, tirionEnv } from "../src/agents/tirion-runner.js";
import type { TirionConfig } from "../src/agents/tirion-runner.js";

import type { CommandSubagentRunner } from "@future-agi/omega-core";

// Keys the Omega local sandbox adds itself (temp dirs and a reaper id) plus shell-set ones.
const SANDBOX_KEYS = ["HOME", "PATH", "FAKE_TIRION_STATUS", "TMP", "TMPDIR", "TEMP", "_OMEGA_SBX_REAP_ID", "PWD", "SHLVL", "_", "OLDPWD"];
const fake = resolve("test/fakes/fake-tirion.sh");

function cfg(over: Partial<TirionConfig> = {}): TirionConfig {
  return {
    bin: fake,
    profile: "prof",
    model: "mod",
    allowTools: [],
    denyTools: [],
    runsPerNight: 15,
    timeoutSeconds: 30,
    ...over,
  };
}

describe("buildTirionArgs", () => {
  const paths = { worktree: "/w/t", resultFile: "/w/r.json", promptFile: "/w/p.md" };
  it("builds the line with tool lists", () => {
    expect(buildTirionArgs(cfg({ allowTools: ["a", "b"], denyTools: ["c"] }), paths)).toEqual([
      "--cd", "/w/t", "--access", "workspace",
      "--build-provider-profile", "prof", "--build-base-model", "mod",
      "--prompt-permission-mode", "fail-on-ask",
      "--allow-tool", "a", "--allow-tool", "b", "--deny-tool", "c",
      "--max-model-requests", "40", "--timeout", "30",
      "--reasoning-effort", "high",
      "--format", "result-json", "--result-file", "/w/r.json", "--prompt", "@/w/p.md",
    ]);
  });
  it("builds the line without tool lists", () => {
    const args = buildTirionArgs(cfg(), paths);
    expect(args).not.toContain("--allow-tool");
    expect(args).not.toContain("--deny-tool");
    expect(args.slice(8, 12)).toEqual(["--prompt-permission-mode", "fail-on-ask", "--max-model-requests", "40"]);
  });
  it("passes the configured reasoning effort", () => {
    const args = buildTirionArgs(cfg({ reasoningEffort: "xhigh" }), paths);
    expect(args[args.indexOf("--reasoning-effort") + 1]).toBe("xhigh");
  });
  it("rejects relative paths", () => {
    expect(() => buildTirionArgs(cfg(), { ...paths, worktree: "t" })).toThrow(/worktree/);
    expect(() => buildTirionArgs(cfg(), { ...paths, resultFile: "r" })).toThrow(/resultFile/);
    expect(() => buildTirionArgs(cfg(), { ...paths, promptFile: "p" })).toThrow(/promptFile/);
  });
});

describe("tirionEnv", () => {
  it("keeps only HOME and PATH plus extras", () => {
    expect(tirionEnv({ HOME: "/h", PATH: "/p", TOKEN: "x" }, { A: "1" })).toEqual({ HOME: "/h", PATH: "/p", A: "1" });
    expect(tirionEnv({})).toEqual({});
  });
});

describe("runTirion with fake", () => {
  let dir: string;
  let resultFile: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tirion-test-"));
    resultFile = join(dir, "result.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const run = (extraEnv: Record<string, string> = {}) =>
    runTirion({
      tirion: cfg(),
      worktree: dir,
      resultFile,
      promptFile: join(dir, "prompt.md"),
      env: { HOME: process.env.HOME, PATH: process.env.PATH, SECRET_TOKEN: "leak" },
      extraEnv,
    });

  it.each([0, 1, 75])("returns exit code %i unchanged", async (code) => {
    const r = await run({ FAKE_TIRION_EXIT: String(code) });
    expect(r.exitCode).toBe(code);
    expect(r.signal).toBeNull();
  });

  it("lasts at least as long as the fake sleeps", async () => {
    const r = await run({ FAKE_TIRION_SLEEP: "1" });
    expect(r.elapsedMs).toBeGreaterThanOrEqual(1000);
  });

  it("parses the result and records arguments", async () => {
    const r = await run({ FAKE_TIRION_STATUS: "failed" });
    expect(r.result?.outcome?.status).toBe("failed");
    expect(r.result?.final_text).toBe("ok");
    expect(readFileSync(`${resultFile}.args`, "utf8")).toContain("--result-file");
  });

  it("gives null for a missing result", async () => {
    const r = await run({ FAKE_TIRION_NO_RESULT: "1" });
    expect(r.result).toBeNull();
    expect(existsSync(resultFile)).toBe(false);
  });

  it("passes only HOME, PATH and extraEnv keys", async () => {
    await run({ FAKE_TIRION_STATUS: "completed" });
    const names = readFileSync(`${resultFile}.env`, "utf8").split("\n").filter(Boolean);
    expect(names).not.toContain("SECRET_TOKEN");
    expect(names.filter((n) => !SANDBOX_KEYS.includes(n))).toEqual([]);
    expect(names).toContain("HOME");
    expect(names).toContain("PATH");
  });

  it("reports a timeout or cancel as a signal with a null exit code", async () => {
    for (const [flag, want] of [["timedOut", "timeout"], ["cancelled", "cancelled"]] as const) {
      const runner = { run: () => Promise.resolve({ exitCode: 130, [flag]: true }) } as unknown as CommandSubagentRunner;
      const r = await runTirion({ tirion: cfg(), worktree: dir, resultFile, promptFile: join(dir, "p.md"), env: {}, runner });
      expect(r.exitCode).toBeNull();
      expect(r.signal).toBe(want);
    }
  });
});

describe("parseTirionResult", () => {
  it("returns null for invalid json and non-objects", () => {
    const d = mkdtempSync(join(tmpdir(), "tirion-parse-"));
    try {
      const f = join(d, "x.json");
      expect(parseTirionResult(f)).toBeNull();
      writeFileSyncSafe(f, "{bad");
      expect(parseTirionResult(f)).toBeNull();
      writeFileSyncSafe(f, "[1]");
      expect(parseTirionResult(f)).toBeNull();
      writeFileSyncSafe(f, '{"a":1}');
      expect(parseTirionResult(f)).toEqual({ a: 1 });
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});

import { writeFileSync } from "node:fs";
function writeFileSyncSafe(f: string, c: string): void {
  writeFileSync(f, c);
}
