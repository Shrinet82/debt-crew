import { existsSync } from "node:fs";
import type { Server } from "node:http";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { EXIT_CONFIG, type Env } from "../config.js";
import { closeLedger } from "../ledger/db.js";
import { dataDirOf } from "../night.js";
import { openReadOnlyLedger, readTargetRepo } from "./data.js";
import { createDashboardServer } from "./server.js";

export const DEFAULT_PORT = 8787;
export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_CONFIG = "debt-crew.config.json";
export const LOOPBACK_HOSTS: readonly string[] = ["127.0.0.1", "::1", "localhost"];
export const USAGE = "usage: dashboard [--port <port>] [--host 127.0.0.1|::1|localhost] [--config <file>]\n";

export interface DashboardArgs {
  port: number;
  host: string;
  config: string;
  configGiven: boolean;
}

export const isLoopback = (host: string): boolean => LOOPBACK_HOSTS.includes(host.toLowerCase());

/** The parsed flags, or null when they are not valid. */
export function parseDashboardArgs(argv: readonly string[]): DashboardArgs | null {
  let values: { port?: string; host?: string; config?: string };
  try {
    values = parseArgs({
      args: [...argv],
      options: { port: { type: "string" }, host: { type: "string" }, config: { type: "string" } },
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
  };
}

export const urlOf = (host: string, port: number): string => `http://${host.includes(":") ? `[${host}]` : host}:${port}/`;

export interface DashboardCliOptions {
  argv: readonly string[];
  env: Env;
  repoRoot: string;
  cwd: string;
  out: (text: string) => void;
  err: (text: string) => void;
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
  const ledger = openReadOnlyLedger(ledgerPath);
  const server = createDashboardServer({ ledger, repo }, (line) => o.err(`${line}\n`));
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
