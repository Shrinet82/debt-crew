import { appendFileSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CrewChat, MAX_DIFF_CHARS, runChatTool, type ChatData } from "../src/agents/crew-chat.js";
import { answerHtml, askPage } from "../src/dashboard/ask.js";
import { appendChatUsage, CHAT_USAGE_FILE, parseChatUsageLine, readChatUsage } from "../src/dashboard/chat-usage.js";
import { openReadOnlyLedger } from "../src/dashboard/data.js";
import { allowedHref, diffLines, looksLikeDiff } from "../src/dashboard/markdown.js";
import { createDashboardServer } from "../src/dashboard/server.js";
import { buildUsage } from "../src/dashboard/usage.js";
import { usd } from "../src/dashboard/viz.js";
import { closeLedger, insertItem, openLedger, writeOutcome, type Ledger } from "../src/ledger/db.js";
import { answer, rawRequest, scriptedProvider } from "./fakes/chat-provider.js";
import { NIGHT_1, seedDashboardLedger, type SeededLedger } from "./fakes/dashboard-ledger.js";

const none = { runs: [], items: [], prs: [] };
const known = { runs: ["night-2026-12-01"], items: ["a7c1f0"], prs: [69] };
const render = (text: string, citations = known, repo: string | null = "o/r"): string => answerHtml(text, citations, repo).value;

describe("markdown answers", () => {
  it("escapes raw html and keeps a lone paragraph bare", () => {
    expect(render("<script>alert(1)</script> & <b>x</b>", none)).toBe("&lt;script&gt;alert(1)&lt;/script&gt; &amp; &lt;b&gt;x&lt;/b&gt;");
    expect(render("<img src=x onerror=alert(1)>\n\n- <i>one</i>", none)).not.toContain("<img");
  });

  it("renders paragraphs, line breaks, lists, bold and inline code", () => {
    const out = render("First line\nsecond line\n\n- one\n- **two**\n\n1. a\n2. `b`", none);
    expect(out).toContain("<p>First line<br>second line</p>");
    expect(out).toContain("<ul><li>one</li><li><strong>two</strong></li></ul>");
    expect(out).toContain("<ol><li>a</li><li><code>b</code></li></ol>");
  });

  it("links only the target repo on GitHub and the dashboard's own paths", () => {
    expect(render("[PR](https://github.com/o/r/pull/69)", none)).toBe('<a href="https://github.com/o/r/pull/69" rel="noreferrer">PR</a>');
    expect(render("[run](/runs/night-1)", none)).toContain('<a href="/runs/night-1" rel="noreferrer">run</a>');
    const evil = render("[click](https://evil.example/x)", none);
    expect(evil).toBe("click (https://evil.example/x)");
    expect(render("[x](javascript:alert(1))", none)).not.toContain("<a");
    expect(render("[x](//evil.example)", none)).not.toContain("<a");
    expect(render("[x](https://github.com/other/repo/pull/1)", none)).not.toContain("<a");
    expect(render("[x](https://github.com/o/r/pull/1)", none, null)).not.toContain("<a");
    expect(allowedHref("https://github.com/o/r/pull/1?a=b#c", "o/r")).toBe(true);
    expect(allowedHref('https://github.com/o/r/"onmouseover=', "o/r")).toBe(false);
  });

  it("links run ids, item ids and PRs outside code only", () => {
    const out = render("See `a7c1f0` and #69 in night-2026-12-01.\n\n```\nnight-2026-12-01 a7c1f0 #69\n```\n\nA `night-2026-12-01 x` span", known);
    expect(out).toContain('<a href="/items/a7c1f0"><code>a7c1f0</code></a>');
    expect(out).toContain('<a href="https://github.com/o/r/pull/69" rel="noreferrer">#69</a>');
    expect(out).toContain('<a href="/runs/night-2026-12-01">night-2026-12-01</a>');
    expect(out).toContain('<pre class="code"><code>night-2026-12-01 a7c1f0 #69</code></pre>');
    expect(out).toContain("<code>night-2026-12-01 x</code>");
  });

  it("renders diff blocks with tinted, numbered lines and escapes their text", () => {
    const text = "Fixed:\n\n```diff\n@@ -10,3 +10,3 @@\n keep\n-old <b>\n+new\n```";
    const out = render(text, none);
    expect(out).toContain('<pre class="diff">');
    expect(out).toContain('<span class="hunk">@@ -10,3 +10,3 @@</span>');
    expect(out).toContain('<span class=""><span class="ln">10</span> keep</span>');
    expect(out).toContain('<span class="del"><span class="ln">11</span>-old &lt;b&gt;</span>');
    expect(out).toContain('<span class="add"><span class="ln">11</span>+new</span>');
    expect(out).not.toContain("<b>");
  });

  it("treats an untagged fence of plus and minus lines as a diff, and plain code as code", () => {
    expect(looksLikeDiff("", ["-a", "+b"])).toBe(true);
    expect(looksLikeDiff("", ["const x = 1;", "return x;"])).toBe(false);
    expect(looksLikeDiff("diff", ["anything"])).toBe(true);
    expect(render("```\n-a\n+b\n```", none)).toContain('<span class="add">+b</span>');
    expect(render("```ts\nconst a = 1 < 2;\n```", none)).toContain('<pre class="code"><code>const a = 1 &lt; 2;</code></pre>');
    expect(diffLines(["--- a/f", "+++ b/f", "-x", "+y"]).map((l) => l.value)).toEqual([
      '<span class="">--- a/f</span>',
      '<span class="">+++ b/f</span>',
      '<span class="del">-x</span>',
      '<span class="add">+y</span>',
    ]);
  });

  it("closes an unfinished fence at the end of the answer", () => {
    expect(render("```diff\n+a", none)).toContain('<span class="add">+a</span>');
  });
});

describe("chat tools: times and patches", () => {
  let seeded: SeededLedger;
  let data: ChatData;
  beforeAll(() => {
    seeded = seedDashboardLedger();
    const ledger = openLedger(seeded.path, { now: () => "2026-12-01T23:00:00.000Z" });
    try {
      insertItem(ledger, { id: "aaa-late", runId: NIGHT_1, ruleKey: "ts:S5", file: "src/late.ts", issueKeys: ["K"] });
      writeOutcome(ledger, { itemId: "aaa-late", attempt: 1, verdict: "KEEP" }, { diff: "+late\n", linesChanged: 1, prNumber: 70 });
    } finally {
      closeLedger(ledger);
    }
    const early = openLedger(seeded.path, { now: () => "2026-12-01T01:00:00.000Z" });
    try {
      insertItem(early, { id: "zzz-early", runId: NIGHT_1, ruleKey: "ts:S6", file: "src/early.ts", issueKeys: ["K2"] });
      writeOutcome(
        early,
        { itemId: "zzz-early", attempt: 1, verdict: "KEEP" },
        { diff: `@@ -1,1 +1,1 @@\n-old\n+${"n".repeat(MAX_DIFF_CHARS + 500)}\n`, linesChanged: 2, prNumber: 69, issueMessages: JSON.stringify(["Remove this"]) },
      );
    } finally {
      closeLedger(early);
    }
    data = { ledger: openReadOnlyLedger(seeded.path), repo: "o/r" };
  });
  afterAll(() => {
    closeLedger(data.ledger);
    rmSync(seeded.dir, { recursive: true, force: true });
  });

  it("get_run sorts items by decision time and carries the times", () => {
    const r = runChatTool(data, "get_run", { runId: NIGHT_1 }) as { items: { id: string; startedUtc: string | null; decidedUtc: string | null }[] };
    const decided = r.items.filter((i) => i.decidedUtc !== null).map((i) => i.decidedUtc as string);
    expect(r.items[0]?.id).toBe("zzz-early");
    expect(decided).toEqual([...decided].sort());
    expect(r.items.find((i) => i.id === "aaa-late")?.decidedUtc).toBe("2026-12-01T23:00:00.000Z");
    const firstUndecided = r.items.findIndex((i) => i.decidedUtc === null);
    if (firstUndecided >= 0) expect(r.items.slice(firstUndecided).every((i) => i.decidedUtc === null)).toBe(true);
    expect(r.items.every((i) => "startedUtc" in i)).toBe(true);
    expect(runChatTool(data, "get_run", { runId: "nope" })).toMatchObject({ found: false });
  });

  it("list_runs carries each run's kind, start and end", () => {
    const r = runChatTool(data, "list_runs") as { rows: { runId: string; kind: string; startedUtc: string; endedUtc: string | null }[] };
    expect(r.rows.find((x) => x.runId === NIGHT_1)).toMatchObject({ kind: "night", startedUtc: expect.any(String) });
  });

  it("get_item with diff returns the final attempt's patch, cut at 4,000 characters, with its facts", () => {
    const r = runChatTool(data, "get_item", { itemId: "zzz-early", diff: true }) as Record<string, unknown>;
    expect(r).toMatchObject({ found: true, itemId: "zzz-early", attempt: 1, ruleKey: "ts:S6", file: "src/early.ts", linesChanged: 2, prNumber: 69, truncated: true });
    expect(r.issueMessages).toEqual(["Remove this"]);
    expect((r.patch as string).length).toBe(MAX_DIFF_CHARS);
    expect(r.patchChars).toBeGreaterThan(MAX_DIFF_CHARS);
  });

  it("get_item with diff returns a short patch whole, picks the given attempt and the final one", () => {
    const final = runChatTool(data, "get_item", { itemId: "a", diff: true }) as { attempt: number; patch: string; truncated: boolean };
    expect(final.attempt).toBe(2);
    expect(final.truncated).toBe(false);
    expect(final.patch.length).toBeGreaterThan(0);
    const first = runChatTool(data, "get_item", { itemId: "a", diff: true, attempt: 1 }) as { attempt: number; patch: string; verdict: string };
    expect(first).toMatchObject({ attempt: 1, patch: "-old\n+bad\n", verdict: "REJECT" });
    expect(runChatTool(data, "get_item", { itemId: "a", diff: true, attempt: 9 })).toMatchObject({ found: true, patch: null });
    expect(runChatTool(data, "get_item", { itemId: "zzz", diff: true })).toMatchObject({ found: false });
  });

  it("get_item without diff still returns the whole item", () => {
    expect(runChatTool(data, "get_item", { itemId: "a" })).toHaveProperty("attempts");
  });
});

describe("chat page", () => {
  it("shows no token or cost text", () => {
    const page = askPage("fake:chat", "");
    const text = `${page.body.value}${page.script ?? ""}`;
    expect(text).not.toMatch(/tokens?\b/i);
    expect(text).not.toMatch(/\$\d|toFixed|costUsd|usage/i);
    expect(text).toContain("Looked at");
  });
});

describe("chat usage log", () => {
  let seeded: SeededLedger;
  let ledger: Ledger;
  let dir: string;
  let server: Server;
  let base: string;
  const QUESTION = "zebra-question-text";
  const ANSWER = "Zebra answer text";

  beforeAll(async () => {
    seeded = seedDashboardLedger();
    ledger = openReadOnlyLedger(seeded.path);
    dir = mkdtempSync(join(tmpdir(), "chat-usage-"));
    const provider = scriptedProvider([answer(ANSWER)]);
    const chat = new CrewChat({ ledger, repo: "o/r", provider, prices: { inputPerMillion: 1, outputPerMillion: 2 }, dataDir: dir });
    server = createDashboardServer({ ledger, repo: "o/r", chat, dataDir: dir });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((ok) => {
      server.close(() => ok());
      server.closeAllConnections();
    });
    closeLedger(ledger);
    rmSync(seeded.dir, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads zeros from a missing file", () => {
    expect(readChatUsage(dir)).toEqual({ calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, models: [] });
    const u = buildUsage(ledger, "o/r", "live", readChatUsage(dir));
    expect(u.agents.find((a) => a.agent === "chat")).toMatchObject({ recorded: true, calls: 0 });
  });

  it("writes one line per answered question with no question or answer text, at mode 0600", async () => {
    const host = new URL(base).host;
    const res = await rawRequest(base, {
      headers: { host, origin: `http://${host}`, "content-type": "application/json" },
      body: JSON.stringify({ question: QUESTION }),
    });
    expect(res.status).toBe(200);
    const path = join(dir, CHAT_USAGE_FILE);
    const text = readFileSync(path, "utf8");
    expect(text).not.toContain(QUESTION);
    expect(text).not.toContain(ANSWER);
    expect(text.trim().split("\n")).toHaveLength(1);
    expect(JSON.parse(text)).toMatchObject({ model: "fake:chat", inputTokens: 200, outputTokens: 40, tools: [] });
    expect(JSON.parse(text).ts).toEqual(expect.any(String));
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("sums the log on the Usage page and get_usage, skipping corrupt lines, and keeps it out of cost per kept fix", async () => {
    appendFileSync(join(dir, CHAT_USAGE_FILE), "not json\n{\"inputTokens\":\"x\"}\n\n");
    appendChatUsage(dir, { ts: "2026-12-02T00:00:00.000Z", model: "fake:chat", inputTokens: 1000, outputTokens: 100, costUsd: 0.5, tools: ["get_run"] });
    const totals = readChatUsage(dir);
    expect(totals).toMatchObject({ calls: 2, inputTokens: 1200, outputTokens: 140, models: ["fake:chat"] });
    expect(totals.costUsd).toBeCloseTo(0.5 + 200e-6 + 80e-6);

    const page = await (await fetch(`${base}/usage`)).text();
    expect(page).toContain(`chat ${usd(totals.costUsd)} (all time)`);
    const bench = await (await fetch(`${base}/usage?bench=1`)).text();
    expect(bench).toContain(`chat ${usd(totals.costUsd)} (all time)`);
    expect(page).not.toContain("not recorded");

    const api = (await (await fetch(`${base}/api/usage`)).json()) as { chat: { calls: number }; summary: { costUsd: number } };
    expect(api.chat.calls).toBe(2);
    expect(api.summary.costUsd).toBe(buildUsage(ledger, "o/r").summary.costUsd);

    const viaTool = runChatTool({ ledger, repo: "o/r", dataDir: dir }, "get_usage") as unknown as { chat: { calls: number }; agents: { agent: string; calls: number }[] };
    expect(viaTool.chat.calls).toBe(2);
    expect(viaTool.agents.find((a) => a.agent === "chat")?.calls).toBe(2);
  });

  it("parses a log line defensively", () => {
    expect(parseChatUsageLine("[]")).toBeNull();
    expect(parseChatUsageLine('{"inputTokens":1,"outputTokens":2,"costUsd":-1}')).toBeNull();
    expect(parseChatUsageLine('{"inputTokens":1,"outputTokens":2,"costUsd":0.1,"tools":["x",3]}')).toMatchObject({ model: "", tools: ["x"] });
  });
});
