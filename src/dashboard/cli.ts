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
export const USAGE = "usage: dashboard [--port <port>] [--host 127.0.0.1|::1|localhost] [--config <file>] [--no-chat]\n";

export interface DashboardArgs {
  port: number;
  host: string;
  config: string;
  configGiven: boolean;
  /** True with `--chat`, which changes nothing (chat is on by default); absent otherwise. */
  chat?: boolean;
  /** True with `--no-chat`: chat is off. Absent otherwise. */
  noChat?: boolean;
}

export const isLoopback = (host: string): boolean => LOOPBACK_HOSTS.includes(host.toLowerCase());

/** The parsed flags, or null when they are not valid. */
export function parseDashboardArgs(argv: readonly string[]): DashboardArgs | null {
  let values: { port?: string; host?: string; config?: string; chat?: boolean; "no-chat"?: boolean };
  try {
    values = parseArgs({
      args: [...argv],
      options: { port: { type: "string" }, host: { type: "string" }, config: { type: "string" }, chat: { type: "boolean" }, "no-chat": { type: "boolean" } },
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
    ...(values["no-chat"] === true ? { noChat: true } : {}),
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
  return parsed.success ? chatModelsOf(parsed.data.models) : `chat needs in ${path}:\n${formatIssues(parsed.error.issues).join("\n")}`;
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

/**
 * Why the Bedrock model cannot be reached from this environment, or null when credentials are present:
 * a profile, an access key pair, a web identity token file or container credentials. Names only, never values.
 */
export function missingAwsCredentials(env: Env): string | null {
  const has = (k: string): boolean => (env[k] ?? "") !== "";
  const found =
    has("AWS_PROFILE") ||
    (has("AWS_ACCESS_KEY_ID") && has("AWS_SECRET_ACCESS_KEY")) ||
    has("AWS_WEB_IDENTITY_TOKEN_FILE") ||
    has("AWS_CONTAINER_CREDENTIALS_RELATIVE_URI") ||
    has("AWS_CONTAINER_CREDENTIALS_FULL_URI");
  return found ? null : "no AWS credentials in the environment (set AWS_PROFILE, or AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY)";
}

/** Chat on with its provider, off or unavailable with the reason, or a config error the dashboard exits on. */
export type ChatSetup =
  | { state: "on"; provider: ModelProvider; prices: Prices }
  | { state: "off" | "unavailable"; reason: string }
  | { state: "error"; message: string };

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The chat of this start. A missing config file or missing AWS credentials leave chat unavailable; a config
 * the crew's schema rejects, or a model provider that is not supported, is an error. Never a credential value.
 */
export function chatSetup(args: DashboardArgs, configPath: string, o: DashboardCliOptions): ChatSetup {
  if (args.noChat === true) return { state: "off", reason: "the dashboard was started with --no-chat" };
  if (!existsSync(configPath)) return { state: "unavailable", reason: `no config file at ${configPath}` };
  const models = readChatModels(configPath);
  if (typeof models === "string") return { state: "error", message: models };
  if (o.makeProvider === undefined && models.agent.startsWith("bedrock:")) {
    const missing = missingAwsCredentials(o.env);
    if (missing !== null) return { state: "unavailable", reason: missing };
  }
  try {
    const provider = (o.makeProvider ?? ((m, env) => createAgentModel({ models: m }, env)))(models, o.env);
    return { state: "on", provider, prices: models.prices };
  } catch (e) {
    return { state: "error", message: `chat cannot use model ${models.agent}: ${errorText(e)}` };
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
  const setup = chatSetup(args, configPath, o);
  if (setup.state === "error") {
    o.err(`${setup.message}\n`);
    return { exitCode: EXIT_CONFIG };
  }
  const ledger = openReadOnlyLedger(ledgerPath);
  const dataDir = dataDirOf(o.repoRoot, o.env);
  const chat = setup.state === "on" ? new CrewChat({ ledger, repo, dataDir, provider: setup.provider, prices: setup.prices, log: (line) => o.out(`${line}\n`) }) : null;
  const chatUnavailable = setup.state === "on" ? null : setup.reason;
  const server = createDashboardServer({ ledger, repo, chat, chatUnavailable, dataDir }, (line) => o.err(`${line}\n`));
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
  o.out(chat === null ? `chat is ${setup.state === "off" ? "off" : "unavailable"}: ${chatUnavailable}\n` : `chat is on with model ${chat.modelId}\n`);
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
