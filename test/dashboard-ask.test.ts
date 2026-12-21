import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CrewChat } from "../src/agents/crew-chat.js";
import { configSchema, EXIT_CONFIG } from "../src/config.js";
import { answerHtml, isJsonContentType, isOwnOrigin } from "../src/dashboard/ask.js";
import { parseDashboardArgs, readChatModels, runDashboardCli, type RunningDashboard } from "../src/dashboard/cli.js";
import { openReadOnlyLedger } from "../src/dashboard/data.js";
import { createDashboardServer } from "../src/dashboard/server.js";
import { closeLedger, type Ledger } from "../src/ledger/db.js";
import { answer, rawRequest, scriptedProvider, toolCall, type Scripted } from "./fakes/chat-provider.js";
import { NIGHT_1, seedDashboardLedger, type SeededLedger } from "./fakes/dashboard-ledger.js";

const PRICES = { inputPerMillion: 0.06, outputPerMillion: 0.24 };

const listen = (server: Server): Promise<string> =>
  new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
const close = (server: Server): Promise<void> =>
  new Promise((ok) => {
    server.close(() => ok());
    server.closeAllConnections();
  });
const sha = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

describe("ask API", () => {
  let seeded: SeededLedger;
  let ledger: Ledger;
  let before: string;
  let script: Scripted[] = [];
  const logs: string[] = [];
  let chatServer: Server;
  let offServer: Server;
  let base: string;
  let offBase: string;
  let host: string;

  beforeAll(async () => {
    seeded = seedDashboardLedger();
    before = sha(seeded.path);
    ledger = openReadOnlyLedger(seeded.path);
    const provider = scriptedProvider([(req) => {
      const step = script.shift();
      if (step === undefined) throw new Error("script ran out");
      return typeof step === "function" ? step(req) : step;
    }]);
    const chat = new CrewChat({ ledger, repo: "o/r", provider, prices: PRICES, log: (l) => logs.push(l) });
    chatServer = createDashboardServer({ ledger, repo: "o/r", chat });
    offServer = createDashboardServer({ ledger, repo: "o/r" });
    base = await listen(chatServer);
    offBase = await listen(offServer);
    host = new URL(base).host;
  });
  afterAll(async () => {
    await close(chatServer);
    await close(offServer);
    closeLedger(ledger);
    rmSync(seeded.dir, { recursive: true, force: true });
  });

  const json = { "content-type": "application/json" };
  const post = (body: unknown, headers: Record<string, string> = {}, at = base) =>
    rawRequest(at, { headers: { host: new URL(at).host, origin: `http://${new URL(at).host}`, ...json, ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

  it("answers a question with citations, tool calls, usage and linked, escaped HTML", async () => {
    script = [toolCall("get_item", { itemId: "a" }), answer(`Item a was kept as PR #11 in ${NIGHT_1}. <script>alert(1)</script>`)];
    const res = await post({ question: "What happened on item a?", history: [{ role: "user", text: "hi" }] });
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("application/json; charset=utf-8");
    const r = JSON.parse(res.body) as { citations: unknown; toolCalls: unknown; usage: { inputTokens: number }; answerHtml: string; error: unknown };
    expect(r.error).toBeNull();
    expect(r.citations).toEqual({ runs: [NIGHT_1], items: ["a"], prs: [11] });
    expect(r.toolCalls).toEqual([{ name: "get_item", input: { itemId: "a" } }]);
    expect(r.usage.inputTokens).toBe(300);
    expect(r.answerHtml).toContain('Item <a href="/items/a">a</a>');
    expect(r.answerHtml).toContain('<a href="https://github.com/o/r/pull/11" rel="noreferrer">PR #11</a>');
    expect(r.answerHtml).toContain(`<a href="/runs/${NIGHT_1}">${NIGHT_1}</a>`);
    expect(r.answerHtml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(r.answerHtml).not.toContain("<script>");
    expect(logs.at(-1)).toMatch(/^ask: tools=get_item calls=1 /);
    expect(logs.join("\n")).not.toContain("What happened");
  });

  it("refuses a missing or foreign Origin with 403", async () => {
    expect((await rawRequest(base, { headers: { host, ...json }, body: "{}" })).status).toBe(403);
    for (const origin of ["http://evil.example", "null", `https://${host}`, "http://localhost:1"]) {
      expect((await post({ question: "q" }, { origin })).status).toBe(403);
    }
    expect((await post({ question: "q" }, { host: "evil.example", origin: "http://evil.example" })).status).toBe(403);
  });

  it("refuses a wrong content type with 415", async () => {
    expect((await post("question=q", { "content-type": "application/x-www-form-urlencoded" })).status).toBe(415);
    expect((await post("q", { "content-type": "text/plain" })).status).toBe(415);
  });

  it("refuses a body over 16 KB with 413, with or without a content-length", async () => {
    const big = JSON.stringify({ question: "q", pad: "x".repeat(17_000) });
    expect((await post(big)).status).toBe(413);
    const chunked = await rawRequest(base, { headers: { host, origin: `http://${host}`, ...json }, body: [big.slice(0, 9_000), big.slice(9_000)] });
    expect(chunked.status).toBe(413);
  });

  it("refuses bad bodies and long questions with 400", async () => {
    const long = await post({ question: "q".repeat(501) });
    expect(long.status).toBe(400);
    expect(JSON.parse(long.body)).toEqual({ error: "question is longer than 500 characters" });
    expect((await post("{not json")).status).toBe(400);
    expect((await post({ history: [] })).status).toBe(400);
  });

  it("answers 503 when chat is off", async () => {
    const res = await post({ question: "q" }, {}, offBase);
    expect(res.status).toBe(503);
    expect(JSON.parse(res.body).error).toMatch(/--no-chat|chat is off/);
  });

  it("answers 405 for GET and other methods on /api/ask, and still 405 for POST elsewhere", async () => {
    for (const method of ["GET", "HEAD", "PUT"]) {
      const res = await rawRequest(base, { method, headers: { host, origin: `http://${host}` } });
      expect(res.status).toBe(405);
      expect(res.headers.allow).toBe("POST");
    }
    expect((await rawRequest(base, { path: "/api/runs", headers: { host, origin: `http://${host}`, ...json }, body: "{}" })).status).toBe(405);
  });

  it("answers 429 to a second question while one is being answered", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((ok) => (release = ok));
    script = [async () => (await gate, answer("done"))];
    const first = post({ question: "one" });
    await new Promise((ok) => setTimeout(ok, 50));
    const second = await post({ question: "two" });
    expect(second.status).toBe(429);
    release();
    expect((await first).status).toBe(200);
  });

  it("lists the ask route in /api and serves the Ask page with the question prefilled", async () => {
    const routes = (await (await fetch(`${base}/api`)).json()) as { routes: { path: string }[] };
    expect(routes.routes.map((r) => r.path)).toContain("/api/ask");
    const page = await (await fetch(`${base}/ask?q=${encodeURIComponent('What happened on item <b>"a"</b>?')}`)).text();
    expect(page).toContain('href="/ask"');
    expect(page).toContain("What happened on item &lt;b&gt;&quot;a&quot;&lt;/b&gt;?</textarea>");
    expect(page).toContain("fake:chat");
    expect(page).toContain('fetch("/api/ask"');
    expect(page.match(/<script/g)).toHaveLength(1);
    const off = await (await fetch(`${offBase}/ask`)).text();
    expect(off).toContain("Chat unavailable");
    expect(off).toContain("--no-chat");
    expect(off).not.toContain("ask-form");
  });

  it("links run and item pages to the Ask page", async () => {
    expect(await (await fetch(`${base}/items/a`)).text()).toContain(`href="/ask?q=${encodeURIComponent("What happened on item a?")}"`);
    expect(await (await fetch(`${base}/runs/${NIGHT_1}`)).text()).toContain("Ask about this");
  });

  it("never writes the ledger file", () => {
    expect(sha(seeded.path)).toBe(before);
    expect(ledger.db.readonly).toBe(true);
  });
});

describe("ask helpers", () => {
  it("accepts only the dashboard's own origin and a JSON content type", () => {
    expect(isOwnOrigin("http://127.0.0.1:8787", "127.0.0.1:8787")).toBe(true);
    expect(isOwnOrigin("http://LOCALHOST:8787", "localhost:8787")).toBe(true);
    expect(isOwnOrigin(undefined, "localhost:8787")).toBe(false);
    expect(isOwnOrigin("http://localhost:8787", undefined)).toBe(false);
    expect(isJsonContentType("application/json; charset=utf-8")).toBe(true);
    expect(isJsonContentType(undefined)).toBe(false);
  });

  it("shows PR numbers without links when the repo is unknown", () => {
    expect(answerHtml("See #11 & item a.", { runs: [], items: ["a"], prs: [11] }, null).value).toBe('See #11 &amp; item <a href="/items/a">a</a>.');
  });
});

describe("dashboard CLI with --chat", () => {
  const out: string[] = [];
  const err: string[] = [];
  let seeded: SeededLedger;
  const options = (argv: string[], env: Record<string, string> = {}) => ({
    argv,
    env,
    repoRoot: seeded.dir,
    cwd: seeded.dir,
    out: (t: string) => out.push(t),
    err: (t: string) => err.push(t),
    makeProvider: () => scriptedProvider([answer("x")], "fake:model"),
  });
  const config = (models: unknown): void =>
    writeFileSync(join(seeded.dir, "cfg.json"), JSON.stringify({ target: { repo: "o/r" }, models }));

  beforeAll(() => {
    seeded = seedDashboardLedger();
  });
  afterAll(() => rmSync(seeded.dir, { recursive: true, force: true }));

  it("parses --chat", () => {
    expect(parseDashboardArgs(["--chat"])).toMatchObject({ chat: true });
    expect(parseDashboardArgs([])).not.toHaveProperty("chat");
  });

  it("reads models.agent and models.prices without tokens", () => {
    config({ agent: "bedrock:m", prices: { inputPerMillion: 1, outputPerMillion: 2 } });
    expect(readChatModels(join(seeded.dir, "cfg.json"))).toEqual({ agent: "bedrock:m", prices: { inputPerMillion: 1, outputPerMillion: 2 } });
    expect(readChatModels(join(seeded.dir, "missing.json"))).toMatch(/cannot read config/);
  });

  it("exits with EXIT_CONFIG when a field is missing or the provider is not supported", async () => {
    config({ agent: "bedrock:m" });
    err.length = 0;
    expect(readChatModels(join(seeded.dir, "cfg.json"))).toEqual({ agent: "bedrock:m", prices: configSchema.shape.models.parse(undefined).prices });
    const started = await runDashboardCli(options(["--port", "0", "--config", "cfg.json", "--chat"]));
    expect(started).not.toHaveProperty("exitCode");
    await (started as RunningDashboard).close();
    config({ agent: "openai:x", prices: { inputPerMillion: 1, outputPerMillion: 2 } });
    const real = { ...options(["--port", "0", "--config", "cfg.json", "--chat"], { AWS_SECRET_ACCESS_KEY: "s3cr3t-value" }), makeProvider: undefined };
    expect(await runDashboardCli(real)).toEqual({ exitCode: EXIT_CONFIG });
    expect(err.join("")).toContain("unsupported model provider");
    expect(err.join("") + out.join("")).not.toContain("s3cr3t-value");
  });

  it("starts with chat on and prints the model id", async () => {
    config({ agent: "bedrock:m", prices: { inputPerMillion: 1, outputPerMillion: 2 } });
    out.length = 0;
    const r = (await runDashboardCli(options(["--port", "0", "--config", "cfg.json", "--chat"]))) as RunningDashboard;
    try {
      expect(out.join("")).toContain("chat is on with model fake:model\n");
      const host = new URL(r.url).host;
      const res = await rawRequest(r.url, { headers: { host, origin: `http://${host}`, "content-type": "application/json" }, body: JSON.stringify({ question: "hi" }) });
      expect(res.status).toBe(200);
      expect(out.join("")).toMatch(/ask: tools=none calls=0 /);
    } finally {
      await r.close();
    }
  });
});
