import { describe, expect, it } from "vitest";
import { checkTirion, type Exec } from "../src/setup/checks.js";
import { runCli, type CliDeps } from "../src/setup/cli.js";

function execWith(found: Record<string, string>): { exec: Exec; calls: string[] } {
  const calls: string[] = [];
  const exec: Exec = async (command) => {
    calls.push(command);
    const out = found[command];
    if (out === undefined) throw new Error("ENOENT");
    return { code: 0, stdout: `${out}\n`, stderr: "" };
  };
  return { exec, calls };
}

describe("checkTirion sources", () => {
  it("uses the config binary when it is not on PATH", async () => {
    const { exec } = execWith({ "/cfg/tirion": "1.2.3" });
    const r = await checkTirion(exec, undefined, "/cfg/tirion");
    expect(r.status).toBe("ok");
    expect(r.detail).toContain("from config");
  });

  it("prefers the flag over the config", async () => {
    const { exec, calls } = execWith({ "/flag/tirion": "9", "/cfg/tirion": "1" });
    const r = await checkTirion(exec, "/flag/tirion", "/cfg/tirion");
    expect(r.detail).toContain("from --tirion-bin");
    expect(calls).toEqual(["/flag/tirion"]);
  });

  it("falls back to PATH without a config", async () => {
    const { exec } = execWith({ tirion: "2.0" });
    const r = await checkTirion(exec, undefined, undefined);
    expect(r.status).toBe("ok");
    expect(r.detail).toBe("2.0");
  });

  it("fails with the hint when absent everywhere", async () => {
    const { exec } = execWith({});
    const r = await checkTirion(exec, "/a", "/b");
    expect(r.status).toBe("fail");
    expect(r.hint).toContain("--tirion-bin");
  });
});

describe("doctor reads tirion.bin from the config", () => {
  it("reports Tirion ok from config", async () => {
    const { exec } = execWith({ "/home/u/.local/bin/tirion": "3.1" });
    const lines: string[] = [];
    const deps = {
      exec,
      fs: { ensureWritable: async () => undefined, freeBytes: async () => 10 * 1024 ** 3 },
      env: {},
      nodeVersion: "22.18.0",
      minNode: ">=22.18",
      workDir: "/w",
      configPath: "/c.json",
      envPath: "/e",
      dashboardPort: 1,
      readFile: async (p: string) => {
        if (p === "/c.json") return JSON.stringify({ tirion: { bin: "/home/u/.local/bin/tirion" } });
        throw new Error("nope");
      },
      fetch: async () => ({ ok: true, status: 200 }),
      lastRun: async () => undefined,
    } as unknown as CliDeps;
    await runCli(["doctor", "--json"], { out: (t) => lines.push(t), err: () => undefined, isTTY: false, env: {} }, deps);
    const report = JSON.parse(lines.join("")) as { checks: { id: string; status: string; detail: string }[] };
    const t = report.checks.find((c) => c.id === "tirion");
    expect(t?.status).toBe("ok");
    expect(t?.detail).toContain("from config");
  });
});
