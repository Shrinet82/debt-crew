import { existsSync, readFileSync } from "node:fs";
import type { Server } from "node:http";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { ModelProvider } from "@future-agi/omega-core";
import { z } from "zod";
import { CrewChat } from "../agents/crew-chat.js";
import type { Prices } from "../agents/dispatcher.js";
import { configSchema, EXIT_CONFIG, formatIssues, type Env, type FileConfig } from "../config.js";
import { closeLedger } from "../ledger/db.js";
import { createAgentModel } from "../models.js";
import { dataDirOf } from "../night.js";
import { openReadOnlyLedger, readTargetRepo } from "./data.js";
import { createDashboardServer } from "./server.js";

export const DEFAULT_PORT = 8787;
export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_CONFIG = "debt-crew.config.json";
export const LOOPBACK_HOSTS: readonly string[] = ["127.0.0.1", "::1", "localhost"];
export const USAGE = "usage: dashboard [--port <port>] [--host 127.0.0.1|::1|localhost] [--config <file>] [--chat]\n";

export interface DashboardArgs {
  port: number;
  host: string;
  config: string;
  configGiven: boolean;
  /** True with `--chat`; absent otherwise. */
  chat?: boolean;
}

export const isLoopback = (host: string): boolean => LOOPBACK_HOSTS.includes(host.toLowerCase());

/** The parsed flags, or null when they are not valid. */
export function parseDashboardArgs(argv: readonly string[]): DashboardArgs | null {
  let values: { port?: string; host?: string; config?: string; chat?: boolean };
  try {
    values = parseArgs({
      args: [...argv],
      options: { port: { type: "string" }, host: { type: "string" }, config: { type: "string" }, chat: { type: "boolean" } },
    }).values;
  } catch {
    return null;
  }
  const port = values.port === undefined ? DEFAULT_PORT : /^\d{1,5}$/.test(values.port) ? Number(values.port) : Number.NaN;
  if (!Number.isInteger(port) || port > 65535) return null;
  return {
    port,
    host: values.host ?? DEFAULT_HOST,
    config: values.config ?? DEFAULT_CONFIG,
    configGiven: values.config !== undefined,
    ...(values.chat === true ? { chat: true } : {}),
  };
}

/** The chat's model spec (in `agent`, so it fits `createAgentModel`) and its prices. */
export interface ChatModels {
  agent: string;
  prices: Prices;
}

/** Only the `models` block of the crew's config schema, with the same defaults. */
const chatConfigSchema = z.object({ models: configSchema.shape.models });

/** `models.chat` and `models.chatPrices`, else `models.agent` and `models.prices`. */
export const chatModelsOf = (models: FileConfig["models"]): ChatModels => ({
  agent: models.chat ?? models.agent,
  prices: models.chatPrices ?? models.prices,
});

/** The chat model and prices of a config file (schema defaults applied), or what is wrong; no tokens are needed or read. */
export function readChatModels(path: string): ChatModels | string {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    return `cannot read config ${path}: ${e instanceof Error ? e.message : String(e)}`;
  }
  const parsed = chatConfigSchema.safeParse(raw);
  return parsed.success ? chatModelsOf(parsed.data.models) : `--chat needs in ${path}:\n${formatIssues(parsed.error.issues).join("\n")}`;
}

export const urlOf = (host: string, port: number): string => `http://${host.includes(":") ? `[${host}]` : host}:${port}/`;

export interface DashboardCliOptions {
  argv: readonly string[];
  env: Env;
  repoRoot: string;
  cwd: string;
  out: (text: string) => void;
  err: (text: string) => void;
  /** The chat model provider; `createAgentModel` (Bedrock, credentials from `env`) by default. */
  makeProvider?: (models: ChatModels, env: Env) => ModelProvider;
}

export interface RunningDashboard {
  server: Server;
  url: string;
  close: () => Promise<void>;
}

function listen(server: Server, port: number, host: string): Promise<void> {
  return new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(port, host, () => {
      server.off("error", fail);
      ok();
    });
  });
}

/** The chat provider and prices from the config file, or what is wrong (never a credential value). */
function chatProvider(configPath: string, o: DashboardCliOptions): { provider: ModelProvider; prices: Prices } | string {
  const models = readChatModels(configPath);
  if (typeof models === "string") return models;
  try {
    const provider = (o.makeProvider ?? ((m, env) => createAgentModel({ models: m }, env)))(models, o.env);
    return { provider, prices: models.prices };
  } catch (e) {
    return `--chat cannot use model ${models.agent}: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/** Starts the dashboard, or returns the exit code when it cannot start. */
export async function runDashboardCli(o: DashboardCliOptions): Promise<RunningDashboard | { exitCode: number }> {
  const args = parseDashboardArgs(o.argv);
  if (args === null) {
    o.err(USAGE);
    return { exitCode: 2 };
  }
  if (!isLoopback(args.host)) {
    o.err(`refusing --host ${args.host}: the dashboard binds to loopback only (${LOOPBACK_HOSTS.join(", ")}); reach it through an SSH tunnel\n`);
    return { exitCode: EXIT_CONFIG };
  }
  const ledgerPath = join(dataDirOf(o.repoRoot, o.env), "ledger.sqlite");
  if (!existsSync(ledgerPath)) {
    o.err(`no ledger at ${ledgerPath}\n`);
    return { exitCode: 1 };
  }
  const configPath = resolve(o.cwd, args.config);
  const repo = readTargetRepo(configPath);
  if (repo === null && args.configGiven) o.err(`no target.repo in ${configPath}; PR numbers are shown without links\n`);
  let chatSetup: { provider: ModelProvider; prices: Prices } | null = null;
  if (args.chat === true) {
    const setup = chatProvider(configPath, o);
    if (typeof setup === "string") {
      o.err(`${setup}\n`);
      return { exitCode: EXIT_CONFIG };
    }
    chatSetup = setup;
  }
  const ledger = openReadOnlyLedger(ledgerPath);
  const chat = chatSetup === null ? null : new CrewChat({ ledger, repo, ...chatSetup, log: (line) => o.out(`${line}\n`) });
  const server = createDashboardServer({ ledger, repo, chat }, (line) => o.err(`${line}\n`));
  try {
    await listen(server, args.port, args.host);
  } catch (e) {
    closeLedger(ledger);
    o.err(`cannot listen on ${args.host}:${args.port}: ${e instanceof Error ? e.message : String(e)}\n`);
    return { exitCode: 1 };
  }
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : args.port;
  const url = urlOf(args.host, port);
  o.out(`dashboard on ${url} (read-only ledger ${ledgerPath})\n`);
  if (chat !== null) o.out(`chat is on with model ${chat.modelId}\n`);
  o.out(`from your machine: ssh -L ${port}:localhost:${port} <vm>, then open http://localhost:${port}/\n`);
  const close = (): Promise<void> =>
    new Promise((done) => {
      server.close(() => {
        closeLedger(ledger);
        done();
      });
      server.closeAllConnections();
    });
  return { server, url, close };
}
