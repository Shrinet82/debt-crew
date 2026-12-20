import { createHash } from "node:crypto";
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EXIT_CONFIG } from "../src/config.js";
import { isLoopback, parseDashboardArgs, runDashboardCli, urlOf, type RunningDashboard } from "../src/dashboard/cli.js";
import { openReadOnlyLedger } from "../src/dashboard/data.js";
import { createDashboardServer, isLoopbackHostHeader, matchRoute } from "../src/dashboard/server.js";
import { closeLedger, type Ledger } from "../src/ledger/db.js";
import { NIGHT_1, seedDashboardLedger, type SeededLedger } from "./fakes/dashboard-ledger.js";

const listen = (server: Server): Promise<string> =>
  new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
const close = (server: Server): Promise<void> =>
  new Promise((ok) => {
    server.close(() => ok());
    server.closeAllConnections();
  });

const fingerprint = (path: string): string => {
  const s = statSync(path);
  return `${s.size}:${s.mtimeMs}:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
};

/** A raw request, so the Host header can be set. */
function rawGet(base: string, path: string, host: string): Promise<number> {
  const url = new URL(path, base);
  return new Promise((ok, fail) => {
    const req = request({ host: url.hostname, port: url.port, path: url.pathname, headers: { host } }, (res) => {
      res.resume();
      ok(res.statusCode ?? 0);
    });
    req.on("error", fail);
    req.end();
  });
}

describe("dashboard server", () => {
  let seeded: SeededLedger;
  let ledger: Ledger;
  let server: Server;
  let base: string;
  let before: string;
  const logs: string[] = [];

  beforeAll(async () => {
    seeded = seedDashboardLedger();
    before = fingerprint(seeded.path);
    ledger = openReadOnlyLedger(seeded.path);
    server = createDashboardServer({ ledger, repo: "o/r" }, (l) => logs.push(l));
    base = await listen(server);
  });
  afterAll(async () => {
    await close(server);
    closeLedger(ledger);
    rmSync(seeded.dir, { recursive: true, force: true });
  });

  const pages = ["/", "/?bench=1", "/runs", `/runs/${NIGHT_1}`, "/runs/test-bench-b1/", "/items/a", "/items/a-b1-with", "/bench", "/touch", "/touch?bench=1"];
  const apis = ["/api", "/api/overview", "/api/overview?bench=1", "/api/now", "/api/runs", `/api/runs/${NIGHT_1}`, "/api/items/a", "/api/bench", "/api/touch", "/api/touch?bench=1"];

  it.each(pages)("serves page %s", async (path) => {
    const res = await fetch(base + path);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await res.text()).toContain("<nav>");
  });

  it.each(apis)("serves API %s", async (path) => {
    const res = await fetch(base + path);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await res.json()).toBeTypeOf("object");
  });

  it("returns the same data in the API", async () => {
    const overview = (await (await fetch(`${base}/api/overview`)).json()) as { tally: { kept: number }; keptFixes: { prUrl: string }[] };
    expect(overview.tally.kept).toBe(2);
    expect(overview.keptFixes[0]?.prUrl).toBe("https://github.com/o/r/pull/11");
    const index = (await (await fetch(`${base}/api`)).json()) as { routes: { path: string }[] };
    expect(index.routes.map((r) => r.path)).toContain("/api/items/:id");
  });

  it.each(["/nope", "/api/nope", "/runs/unknown", "/items/unknown", "/api/items/unknown", "/items/%E0%A4%A", "/runs/a/b"])(
    "answers 404 for %s",
    async (path) => {
      expect((await fetch(base + path)).status).toBe(404);
    },
  );

  it("answers 405 for other methods", async () => {
    for (const method of ["POST", "PUT", "DELETE"]) {
      const res = await fetch(`${base}/api/runs`, { method });
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("GET, HEAD");
    }
  });

  it("answers HEAD without a body", async () => {
    const res = await fetch(`${base}/`, { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
  });

  it("refuses a Host that is not loopback", async () => {
    expect(await rawGet(base, "/api/now", "evil.example:8787")).toBe(403);
    expect(await rawGet(base, "/api/now", "localhost:8787")).toBe(200);
  });

  it("escapes ledger text in HTML", async () => {
    const text = await (await fetch(`${base}/items/a`)).text();
    expect(text).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(text).not.toContain("<script>alert(1)");
    expect(text).toContain("Run the &lt;tests&gt; first.");
    expect(text).toContain("FAIL a.test.ts &lt;expected&gt;");
    expect(text.match(/<script/g)).toHaveLength(1);
  });

  it("links PRs and bench copies", async () => {
    const text = await (await fetch(`${base}/items/a-b1-with`)).text();
    expect(text).toContain('href="/items/a"');
    expect(await (await fetch(`${base}/runs/${NIGHT_1}`)).text()).toContain('href="https://github.com/o/r/pull/11"');
  });

  it("sends the security headers with a nonce matching the inline script and style", async () => {
    const res = await fetch(`${base}/`);
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(csp).toContain("default-src 'self'");
    expect(csp).not.toContain("unsafe-inline");
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toBeTruthy();
    const text = await res.text();
    expect(text).toContain(`<script nonce="${nonce}">`);
    expect(text).toContain(`<style nonce="${nonce}">`);
    expect(text).not.toMatch(/https?:\/\/(?!github\.com)/);
    const api = await fetch(`${base}/api/now`);
    expect(api.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(api.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("never writes the ledger file", async () => {
    for (const path of [...pages, ...apis]) await (await fetch(base + path)).text();
    expect(fingerprint(seeded.path)).toBe(before);
    expect(ledger.db.readonly).toBe(true);
    expect(logs).toEqual([]);
  });
});

describe("dashboard server errors", () => {
  it("answers 500 and logs when a query fails", async () => {
    const seeded = seedDashboardLedger();
    const ledger = openReadOnlyLedger(seeded.path);
    ledger.db.close();
    const logs: string[] = [];
    const server = createDashboardServer({ ledger, repo: null }, (l) => logs.push(l));
    const base = await listen(server);
    try {
      const res = await fetch(`${base}/api/runs`);
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: "internal error" });
      expect(logs[0]).toMatch(/GET \/api\/runs failed/);
    } finally {
      await close(server);
      rmSync(seeded.dir, { recursive: true, force: true });
    }
  });
});

describe("routing helpers", () => {
  it("matches route patterns", () => {
    expect(matchRoute("/runs", "/runs")).toBe("");
    expect(matchRoute("/runs/:id", "/runs/a%20b")).toBe("a b");
    expect(matchRoute("/runs/:id", "/runs")).toBeNull();
    expect(matchRoute("/runs/:id", "/items/a")).toBeNull();
    expect(matchRoute("/runs/:id", "/runs/%E0")).toBeNull();
  });

  it("knows loopback Host headers", () => {
    for (const h of ["localhost", "localhost:8787", "127.0.0.1:1", "[::1]:8787", "LOCALHOST"]) expect(isLoopbackHostHeader(h)).toBe(true);
    for (const h of [undefined, "example.com", "127.0.0.2", "localhost.evil.com:80"]) expect(isLoopbackHostHeader(h)).toBe(false);
  });
});

describe("dashboard CLI", () => {
  const out: string[] = [];
  const err: string[] = [];
  const options = (argv: string[], repoRoot = "/nonexistent") => ({
    argv,
    env: {},
    repoRoot,
    cwd: repoRoot,
    out: (t: string) => out.push(t),
    err: (t: string) => err.push(t),
  });

  it("parses flags", () => {
    expect(parseDashboardArgs([])).toEqual({ port: 8787, host: "127.0.0.1", config: "debt-crew.config.json", configGiven: false });
    expect(parseDashboardArgs(["--port", "9000", "--host", "::1", "--config", "c.json"])).toEqual({ port: 9000, host: "::1", config: "c.json", configGiven: true });
    for (const bad of [["--port", "x"], ["--port", "70000"], ["--port", "-1"], ["--nope"]]) expect(parseDashboardArgs(bad)).toBeNull();
    expect(isLoopback("LocalHost")).toBe(true);
    expect(isLoopback("0.0.0.0")).toBe(false);
    expect(urlOf("::1", 1)).toBe("http://[::1]:1/");
  });

  it("refuses --host 0.0.0.0", async () => {
    err.length = 0;
    expect(await runDashboardCli(options(["--host", "0.0.0.0"]))).toEqual({ exitCode: EXIT_CONFIG });
    expect(err.join("")).toMatch(/refusing --host 0\.0\.0\.0.*loopback only/);
  });

  it("rejects bad flags and a missing ledger", async () => {
    expect(await runDashboardCli(options(["--port", "nope"]))).toEqual({ exitCode: 2 });
    err.length = 0;
    expect(await runDashboardCli(options([]))).toEqual({ exitCode: 1 });
    expect(err.join("")).toContain("no ledger at /nonexistent/.nightshift/ledger.sqlite");
  });

  it("starts on loopback, prints the URL and tunnel hint, and links PRs from the config", async () => {
    const seeded = seedDashboardLedger();
    writeFileSync(join(seeded.dir, "cfg.json"), JSON.stringify({ target: { repo: "o/r" } }));
    out.length = 0;
    const r = (await runDashboardCli(options(["--port", "0", "--config", "cfg.json"], seeded.dir))) as RunningDashboard;
    try {
      expect(r.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
      const port = new URL(r.url).port;
      expect(out.join("")).toContain(`ssh -L ${port}:localhost:${port} <vm>`);
      const overview = (await (await fetch(`${r.url}api/overview`)).json()) as { keptFixes: { prUrl: string | null }[] };
      expect(overview.keptFixes[0]?.prUrl).toBe("https://github.com/o/r/pull/11");
    } finally {
      await r.close();
      rmSync(seeded.dir, { recursive: true, force: true });
    }
  });

  it("warns about a missing config and reports a busy port", async () => {
    const seeded = seedDashboardLedger();
    err.length = 0;
    const first = (await runDashboardCli(options(["--port", "0", "--config", "missing.json"], seeded.dir))) as RunningDashboard;
    try {
      expect(err.join("")).toContain("PR numbers are shown without links");
      const port = new URL(first.url).port;
      expect(await runDashboardCli(options(["--port", port], seeded.dir))).toEqual({ exitCode: 1 });
      expect(err.join("")).toContain(`cannot listen on 127.0.0.1:${port}`);
    } finally {
      await first.close();
      rmSync(seeded.dir, { recursive: true, force: true });
    }
  });
});
