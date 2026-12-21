import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runChatTool } from "../src/agents/crew-chat.js";
import { openReadOnlyLedger } from "../src/dashboard/data.js";
import { addDays, dayLabel, emptyRangeText, inRange, istDate, parseRange, presets, rangeLabel } from "../src/dashboard/range.js";
import { buildUnseen, parseState, readState, STATE_FILE } from "../src/dashboard/seen.js";
import { createDashboardServer } from "../src/dashboard/server.js";
import { closeLedger, type Ledger } from "../src/ledger/db.js";
import { NIGHT_1, NIGHT_2, seedDashboardLedger, type SeededLedger } from "./fakes/dashboard-ledger.js";

interface Ov {
  runs: { live: number };
  nights: { runId: string }[];
}

const params = (s: string): URLSearchParams => new URLSearchParams(s);

describe("date ranges", () => {
  it("puts a run on the IST date it started on", () => {
    expect(istDate("2026-12-18T18:30:00.000Z")).toBe("2026-12-19");
    expect(istDate("2026-12-18T18:29:59.000Z")).toBe("2026-12-18");
    expect(istDate("nope")).toBe("");
    const range = { from: "2026-12-19", to: "2026-12-19" };
    expect(inRange("2026-12-18T18:30:00.000Z", range)).toBe(true);
    expect(inRange("2026-12-18T18:29:00.000Z", range)).toBe(false);
    expect(inRange("nope", range)).toBe(false);
    expect(inRange("nope", undefined)).toBe(true);
  });

  it("parses custom dates and refuses bad ones", () => {
    expect(parseRange(params("from=2026-12-18&to=2026-12-21"))).toEqual({ range: { from: "2026-12-18", to: "2026-12-21" }, error: null });
    expect(parseRange(params("from=2026-12-18")).range).toEqual({ from: "2026-12-18", to: null });
    expect(parseRange(params("")).range).toEqual({ from: null, to: null });
    expect(parseRange(params("from=2026-12-21&to=2026-12-18"))).toEqual({ range: { from: null, to: null }, error: "from is after to" });
    expect(parseRange(params("from=2026-02-30")).error).toMatch(/from must be a date/);
    expect(parseRange(params("to=yesterday")).error).toMatch(/to must be a date/);
  });

  it("builds the presets from today and the latest night", () => {
    const list = presets("2026-12-21", "2026-12-18T18:30:00.000Z");
    expect(list.map((p) => p.range)).toEqual([
      { from: "2026-12-19", to: "2026-12-19" },
      { from: "2026-12-15", to: "2026-12-21" },
      { from: "2026-11-22", to: "2026-12-21" },
      { from: null, to: null },
    ]);
    expect(presets("2026-12-21", null)[0]?.range).toEqual({ from: "2026-12-20", to: "2026-12-20" });
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });

  it("words ranges", () => {
    expect(dayLabel("2026-12-05")).toBe("5 Dec");
    expect(rangeLabel({ from: "2026-12-18", to: "2026-12-21" })).toBe("18 Dec → 21 Dec");
    expect(rangeLabel({ from: "2026-12-18", to: "2026-12-18" })).toBe("18 Dec");
    expect(emptyRangeText({ from: "2026-12-18", to: "2026-12-19" })).toBe("No runs between 18 Dec and 19 Dec.");
  });
});

describe("seen state parsing", () => {
  it("accepts the documented shape and refuses others", () => {
    expect(parseState('{"seenRuns":{"r":"2026-12-01T00:00:00.000Z"},"lastVisit":"2026-12-02T00:00:00.000Z"}')).toEqual({
      seenRuns: { r: "2026-12-01T00:00:00.000Z" },
      lastVisit: "2026-12-02T00:00:00.000Z",
    });
    for (const bad of ["", "{", "[]", "null", '{"seenRuns":[]}', '{"seenRuns":{"r":1}}', '{"seenRuns":{},"lastVisit":3}']) expect(parseState(bad)).toBeNull();
  });
});

describe("dashboard range and seen state", () => {
  let seeded: SeededLedger;
  let ledger: Ledger;
  let server: Server;
  let base: string;
  let dataDir: string;
  const file = (): string => join(dataDir, STATE_FILE);

  beforeAll(async () => {
    seeded = seedDashboardLedger();
    ledger = openReadOnlyLedger(seeded.path);
    dataDir = mkdtempSync(join(tmpdir(), "dash-state-"));
    server = createDashboardServer({ ledger, repo: "o/r", dataDir, now: () => new Date("2026-12-03T10:00:00.000Z") });
    base = await new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
  });
  afterAll(async () => {
    await new Promise<void>((ok) => {
      server.close(() => ok());
      server.closeAllConnections();
    });
    closeLedger(ledger);
    rmSync(seeded.dir, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  });
  beforeEach(() => {
    rmSync(file(), { force: true });
  });

  const json = async <T>(path: string): Promise<T> => (await fetch(base + path)).json() as Promise<T>;
  const post = (body: string, headers: Record<string, string> = {}): Promise<Response> =>
    fetch(`${base}/api/seen`, { method: "POST", body, headers: { origin: base, "content-type": "application/json", ...headers } });

  it("filters the runs API by IST start date", async () => {
    const first = await json<{ runId: string }[]>("/api/runs?from=2026-12-02&to=2026-12-02");
    expect(first.map((r) => r.runId)).toContain(NIGHT_1);
    expect(first.map((r) => r.runId)).not.toContain(NIGHT_2);
    const second = await json<{ runId: string }[]>("/api/runs?from=2026-12-03&to=2026-12-03");
    expect(second.map((r) => r.runId)).toContain(NIGHT_2);
    expect(second.map((r) => r.runId)).not.toContain(NIGHT_1);
    expect((await json<unknown[]>("/api/runs")).length).toBeGreaterThan(second.length);
  });

  it("filters overview, touch points and usage by the range", async () => {
    const all = await json<Ov>("/api/overview");
    const one = await json<Ov>("/api/overview?from=2026-12-03&to=2026-12-03");
    expect(all.runs.live).toBe(2);
    expect(one.runs.live).toBe(1);
    expect(one.nights.map((n) => n.runId)).toEqual([NIGHT_2]);
    const touch = await json<{ files: { key: string }[] }>("/api/touch?from=2026-12-03&to=2026-12-03");
    expect(touch.files.map((f) => f.key)).not.toContain("src/x/a.ts");
    const usage = await json<{ runs: { runId: string }[] }>("/api/usage?from=2026-12-03&to=2026-12-03");
    expect(usage.runs.map((r) => r.runId)).not.toContain(NIGHT_1);
  });

  it("answers 400 on the API for a bad range and falls back to All on pages", async () => {
    for (const path of ["/api/overview", "/api/runs", "/api/touch", "/api/usage"]) {
      const res = await fetch(`${base}${path}?from=2026-12-05&to=2026-12-01`);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "from is after to" });
    }
    const page = await fetch(`${base}/runs?from=2026-12-05&to=2026-12-01`);
    expect(page.status).toBe(200);
    const text = await page.text();
    expect(text).toContain("from is after to; showing all runs");
    expect(text).toContain(NIGHT_1);
  });

  it("shows the control, the chip and range-carrying sidebar links", async () => {
    const text = await (await fetch(`${base}/runs?from=2026-12-02&to=2026-12-03`)).text();
    expect(text).toContain("Last 7 days");
    expect(text).toContain("2 Dec → 3 Dec");
    expect(text).toContain('href="/touch?from=2026-12-02&amp;to=2026-12-03"');
    expect(text).toContain('href="/?from=2026-12-02&amp;to=2026-12-03"');
    expect(text).toContain('aria-label="Clear the date range"');
    expect(await (await fetch(`${base}/bench`)).text()).not.toContain('<div class="range"');
  });

  it("says when no run falls in the range", async () => {
    for (const path of ["/", "/runs", "/touch", "/usage"]) {
      const text = await (await fetch(`${base}${path}?from=2026-12-18&to=2026-12-19`)).text();
      expect(text).toContain("No runs between 18 Dec and 19 Dec.");
    }
  });

  it("marks a run seen when its page opens, with a 0600 state file", async () => {
    expect((await json<{ runs: { runId: string }[] }>("/api/seen")).runs.map((r) => r.runId)).toEqual([NIGHT_1]);
    expect((await fetch(`${base}/runs/${NIGHT_1}`)).status).toBe(200);
    const state = readState(dataDir);
    expect(Object.keys(state.seenRuns)).toEqual([NIGHT_1]);
    expect(state.lastVisit).toBe("2026-12-03T10:00:00.000Z");
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect((await json<{ count: number }>("/api/seen")).count).toBe(0);
  });

  it("updates lastVisit on any page, and leaves unknown runs unseen", async () => {
    await fetch(`${base}/touch`);
    expect(readState(dataDir).lastVisit).toBe("2026-12-03T10:00:00.000Z");
    await fetch(`${base}/runs/unknown`);
    expect(Object.keys(readState(dataDir).seenRuns)).toEqual([]);
  });

  it("lists unseen finished live runs on the Overview banner and Runs page", async () => {
    const home = await (await fetch(`${base}/`)).text();
    expect(home).toContain("1 run since your last visit");
    expect(home).toContain("night 2 Dec");
    expect(home).toContain("Mark all as seen");
    expect(home).not.toContain("night 3 Dec");
    expect(home).toContain('class="new-dot"');
    const runs = await (await fetch(`${base}/runs`)).text();
    expect(runs).toContain('<span class="chip new">new</span>');
    expect(runs.split('<span class="chip new">new</span>')).toHaveLength(2);
    await fetch(`${base}/runs/${NIGHT_1}`);
    const after = await (await fetch(`${base}/`)).text();
    expect(after).not.toContain("since your last visit");
    expect(after).not.toContain('class="new-dot"');
  });

  it("marks everything seen with a POST", async () => {
    const res = await post(JSON.stringify({ all: true }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ count: 0, runs: [] });
    expect(Object.keys(readState(dataDir).seenRuns)).toEqual([NIGHT_1]);
  });

  it("marks listed runs seen and skips unknown ids", async () => {
    const res = await post(JSON.stringify({ runIds: [NIGHT_1, "nope"] }));
    expect(res.status).toBe(200);
    expect(Object.keys(readState(dataDir).seenRuns)).toEqual([NIGHT_1]);
  });

  it("refuses a POST with a bad Origin, content type, host or body", async () => {
    expect((await post("{}", { origin: "http://evil.example" })).status).toBe(403);
    expect((await fetch(`${base}/api/seen`, { method: "POST", body: '{"all":true}', headers: { "content-type": "application/json" } })).status).toBe(403);
    expect((await post('{"all":true}', { "content-type": "text/plain" })).status).toBe(415);
    expect((await post("not json")).status).toBe(400);
    expect((await post("[]")).status).toBe(400);
    expect((await post('{"all":false}')).status).toBe(400);
    expect((await post('{"runIds":[1]}')).status).toBe(400);
    expect((await post(JSON.stringify({ runIds: ["x".repeat(20_000)] }))).status).toBe(413);
    expect((await fetch(`${base}/api/seen`, { method: "PUT" })).status).toBe(405);
  });

  it("treats a corrupt state file as empty and rewrites it", async () => {
    writeFileSync(file(), "{ not json");
    expect((await json<{ count: number }>("/api/seen")).count).toBe(1);
    expect((await fetch(`${base}/`)).status).toBe(200);
    expect(parseState(readFileSync(file(), "utf8"))).not.toBeNull();
    expect(statSync(file()).mode & 0o777).toBe(0o600);
  });

  it("gives the chat tool the same runs as /api/seen", async () => {
    const api = await json<{ count: number; runs: unknown[] }>("/api/seen");
    const tool = runChatTool({ ledger, repo: "o/r", dataDir }, "get_unseen_runs");
    expect(tool).toMatchObject({ found: true, count: api.count, runs: api.runs });
    expect(buildUnseen(ledger, dataDir)).toMatchObject(api);
    expect(runChatTool({ ledger, repo: "o/r" }, "get_unseen_runs")).toMatchObject({ found: true, count: 0, runs: [] });
  });
});
