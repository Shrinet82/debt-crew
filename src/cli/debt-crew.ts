#!/usr/bin/env node
import { execFile } from "node:child_process";
import { mkdir, access, readFile, writeFile, chmod, statfs, constants } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createAgentModel } from "../models.js";
import { readLastRun } from "../setup/ledger.js";
import { runCli, type CliDeps } from "../setup/cli.js";
import type { Exec } from "../setup/checks.js";
import { createPrompter } from "../setup/prompts.js";
import type { LiveDeps, LiveFetch } from "../setup/secrets.js";

const repoRoot = resolve(import.meta.dirname, "..", "..");
const home = homedir();
const workDir = join(home, ".debt-crew-work");

const exec: Exec = (command, args) =>
  new Promise((done, fail) => {
    execFile(command, args, { timeout: 15_000 }, (error, stdout, stderr) => {
      if (error && (error as NodeJS.ErrnoException).code === "ENOENT") {
        fail(error);
        return;
      }
      const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
      done({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });

async function minNode(): Promise<string> {
  const pkg = JSON.parse(await readFile(join(repoRoot, "package.json"), "utf8")) as {
    engines?: { node?: string };
  };
  return pkg.engines?.node ?? "22.18";
}

const liveFetch: LiveFetch = (url, init) => fetch(url, init);

const live: LiveDeps = {
  fetch: liveFetch,
  bedrock: async (model, env) => {
    const provider = createAgentModel({ models: { agent: model } } as Parameters<typeof createAgentModel>[0], env);
    const request = {
      agent: { id: "setup-check", name: "setup-check", instructions: "Reply with ok.", model: provider.id },
      messages: [{ role: "user", content: "ping" }],
      tools: [],
      modalities: ["text"],
    };
    await provider.generate(request as unknown as Parameters<typeof provider.generate>[0]);
  },
};

const fsWrite = {
  readText: async (path: string) => {
    try {
      return await readFile(path, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw e;
    }
  },
  writeText: async (path: string, text: string, mode: number) => {
    await writeFile(path, text, { mode });
    await chmod(path, mode);
  },
  mkdirp: async (dir: string) => {
    await mkdir(dir, { recursive: true });
  },
};

const deps: CliDeps = {
  wizard: {
    exec,
    prompter: () => createPrompter(process.stdin, process.stdout),
    live,
    fs: fsWrite,
    repoRoot,
    configPath: join(workDir, "debt-crew.config.json"),
    configDir: workDir,
    envPath: join(repoRoot, ".env"),
    gitignorePath: join(repoRoot, ".gitignore"),
    now: () => new Date(),
  },
  exec,
  env: process.env,
  nodeVersion: process.version,
  minNode: await minNode(),
  workDir,
  configPath: join(workDir, "debt-crew.config.json"),
  envPath: join(repoRoot, ".env"),
  dashboardPort: 8787,
  readFile: (path: string) => readFile(path, "utf8"),
  fetch: (url: string, init?: { signal?: AbortSignal }) => fetch(url, init),
  lastRun: async () => readLastRun(join(repoRoot, ".nightshift", "ledger.sqlite")),
  fs: {
    ensureWritable: async (dir: string) => {
      await mkdir(dir, { recursive: true });
      await access(dir, constants.W_OK);
    },
    freeBytes: async (dir: string) => {
      const s = await statfs(dir);
      return s.bavail * s.bsize;
    },
  },
};

process.exitCode = await runCli(
  process.argv.slice(2),
  {
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
    isTTY: process.stdout.isTTY === true,
    env: process.env,
  },
  deps,
);
