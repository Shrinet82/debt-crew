import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ConfigError,
  EXIT_CONFIG,
  expandHome,
  loadConfig,
  missingEnv,
} from "../src/config.js";

const minimal = {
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

const fullEnv = {
  HOME: "/home/x",
  GITHUB_TOKEN: "g",
  SONAR_TOKEN: "s",
  AWS_PROFILE: "a",
};

function write(obj: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "dc-"));
  const p = join(dir, "c.json");
  writeFileSync(p, typeof obj === "string" ? obj : JSON.stringify(obj));
  return p;
}

describe("loadConfig", () => {
  it("applies defaults", () => {
    const c = loadConfig(write(minimal), fullEnv);
    expect(c.target.defaultBranch).toBe("main");
    expect(c.sonar.pollSeconds).toBe(30);
    expect(c.sonar.timeoutMinutes).toBe(20);
    expect(c.window).toEqual({ start: "23:30", drainBy: "06:25" });
    expect(c.tirion.runsPerNight).toBe(15);
    expect(c.tirion.timeoutSeconds).toBe(900);
    expect(c.tirion.allowTools).toEqual([]);
    expect(c.tirion.reasoningEffort).toBe("high");
    expect(c.limits).toEqual({ maxFiles: 3, maxLines: 80, maxIssuesPerItem: 5 });
    expect(c.filters.types).toEqual(["CODE_SMELL", "BUG"]);
    expect(c.filters.severities).toEqual(["MINOR", "MAJOR", "CRITICAL"]);
    expect(c.models.agent).toBe("bedrock:amazon.nova-lite-v1:0");
    expect(c.checks.useDocker).toBe(false);
    expect(c.fakes).toBe(false);
    expect(c.env.discordWebhookUrl).toBeUndefined();
  });

  it("accepts and validates reasoningEffort", () => {
    const withEffort = (v: unknown) => write({ ...minimal, tirion: { ...minimal.tirion, reasoningEffort: v } });
    expect(loadConfig(withEffort("xhigh"), fullEnv).tirion.reasoningEffort).toBe("xhigh");
    expect(() => loadConfig(withEffort("max"), fullEnv)).toThrow(/reasoningEffort/);
  });

  it("expands ~ in workDir", () => {
    expect(loadConfig(write(minimal), fullEnv).workDir).toBe("/home/x/.debt-crew-work");
    const c = loadConfig(write({ ...minimal, workDir: "/abs/dir" }), fullEnv);
    expect(c.workDir).toBe("/abs/dir");
  });

  it("errors when ~ is used without HOME", () => {
    expect(() => expandHome("~/x", undefined)).toThrow(ConfigError);
    expect(expandHome("~", "/h")).toBe("/h");
  });

  it("names every bad field", () => {
    const bad = { ...minimal, target: { ...minimal.target, repo: "nope" }, sonar: {} };
    let err: unknown;
    try {
      loadConfig(write(bad), fullEnv);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ConfigError);
    const msg = (err as ConfigError).message;
    expect(msg).toContain("target.repo");
    expect(msg).toContain("sonar.org");
    expect(msg).toContain("sonar.targetProjectKey");
  });

  it("rejects a relative tirion.bin and bad times", () => {
    const bad = {
      ...minimal,
      tirion: { ...minimal.tirion, bin: "tirion" },
      window: { start: "25:00" },
    };
    expect(() => loadConfig(write(bad), fullEnv)).toThrow(/tirion\.bin[\s\S]*window\.start|window\.start[\s\S]*tirion\.bin/);
  });

  it("names a missing token", () => {
    expect(() => loadConfig(write(minimal), { HOME: "/h", SONAR_TOKEN: "s", AWS_PROFILE: "a" })).toThrow(
      /GITHUB_TOKEN/,
    );
  });

  it("reports config and token problems together", () => {
    expect(() => loadConfig(write({}), {})).toThrow(/target[\s\S]*GITHUB_TOKEN|GITHUB_TOKEN[\s\S]*target/);
  });

  it("needs no tokens in fake mode", () => {
    const c = loadConfig(write(minimal), { HOME: "/h", DEBT_CREW_FAKES: "1" });
    expect(c.fakes).toBe(true);
    expect(missingEnv({ DEBT_CREW_FAKES: "1" })).toEqual([]);
  });

  it("passes the optional webhook through", () => {
    const c = loadConfig(write(minimal), { ...fullEnv, DISCORD_WEBHOOK_URL: "https://x" });
    expect(c.env.discordWebhookUrl).toBe("https://x");
  });

  it("throws ConfigError for unreadable or invalid JSON", () => {
    expect(() => loadConfig("/nonexistent/c.json", fullEnv)).toThrow(ConfigError);
    expect(() => loadConfig(write("{not json"), fullEnv)).toThrow(ConfigError);
  });

  it("loads the example file", () => {
    const c = loadConfig("debt-crew.config.example.json", fullEnv);
    expect(c.target.repo).toBe("Shrinet82/highlight.js");
  });

  it("exports the config exit code", () => {
    expect(EXIT_CONFIG).toBe(78);
  });
});
