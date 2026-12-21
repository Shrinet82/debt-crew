#!/usr/bin/env node
import { execFile } from "node:child_process";
import { mkdir, access, readFile, writeFile, chmod, statfs, constants, readdir, stat, copyFile } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { expandHome } from "../config.js";
import { closeLedger, closedInRun, createRun, openLedger } from "../ledger/db.js";
import { prepare } from "../crew/prepare.js";
import type { CrewEnv } from "../crew/env.js";
import type { StepsDeps } from "../setup/finish.js";
import { join, resolve } from "node:path";
import { createAgentModel } from "../models.js";
import { readLastRun } from "../setup/ledger.js";
import { runCli, type CliDeps } from "../setup/cli.js";
import type { Exec } from "../setup/checks.js";
import { createPrompter } from "../setup/prompts.js";
import { parseProfileRegion, type LiveDeps, type LiveFetch } from "../setup/secrets.js";

const repoRoot = resolve(import.meta.dirname, "..", "..");
const home = homedir();
const workDir = join(home, ".debt-crew-work");

const exec: Exec = (command, args, options) =>
  new Promise((done, fail) => {
    const opts = {
      timeout: options?.timeoutMs ?? 15_000,
      cwd: options?.cwd,
      env: options?.env as NodeJS.ProcessEnv | undefined,
      maxBuffer: 16 * 1024 * 1024,
    };
    execFile(command, args, opts, (error, stdout, stderr) => {
      if (error && (error as NodeJS.ErrnoException).code === "ENOENT") {
        fail(error);
        return;
      }
      const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
      done({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });

async function newestMtime(dir: string): Promise<number | undefined> {
  let newest: number | undefined;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const e of entries) {
    const path = join(dir, e.name);
    const t = e.isDirectory() ? await newestMtime(path) : (await stat(path)).mtimeMs;
    if (t !== undefined && (newest === undefined || t > newest)) newest = t;
  }
  return newest;
}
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

const demoDir = join(repoRoot, ".nightshift", "demo");
const steps: StepsDeps = {
  exec,
  platform: process.platform,
  hostname: hostname(),
  nodeBin: process.execPath,
  expectedRoot: join(home, "debt-crew"),
  fs: {
    newestMtimeMs: newestMtime,
    installUnitFiles: async () => {
      const dest = join(home, ".config", "systemd", "user");
      await mkdir(dest, { recursive: true });
      for (const name of await readdir(join(repoRoot, "systemd"))) {
        if (name.endsWith(".service") || name.endsWith(".timer")) {
          await copyFile(join(repoRoot, "systemd", name), join(dest, name));
        }
      }
      return dest;
    },
  },
  prepare: async (config, token) => {
    await mkdir(demoDir, { recursive: true });
    const ledger = openLedger(join(demoDir, "ledger.sqlite"));
    try {
      const runId = `demo-setup-prepare-${Date.now()}`;
      createRun(ledger, runId, "demo");
      const crew = {
        config: { ...config, workDir: expandHome(config.workDir, home) },
        repoRoot,
        dataDir: demoDir,
        workDir: expandHome(config.workDir, home),
        processEnv: { ...process.env, GITHUB_TOKEN: token },
      } as unknown as CrewEnv;
      return await prepare(ledger, crew, runId);
    } finally {
      closeLedger(ledger);
    }
  },
  countHandled: async (runId) => {
    const ledger = openLedger(join(demoDir, "ledger.sqlite"));
    try {
      return closedInRun(ledger, runId).length;
    } finally {
      closeLedger(ledger);
    }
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
    profileRegion: async (profile) => {
      try {
        return parseProfileRegion(await readFile(join(home, ".aws", "config"), "utf8"), profile);
      } catch {
        return undefined;
      }
    },
    steps,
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
