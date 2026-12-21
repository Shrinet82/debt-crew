import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runChatTool } from "../src/agents/crew-chat.js";
import { formatRequeueTable } from "../src/cli/requeue.js";
import { requeueRejected } from "../src/crew/requeue.js";
import { getItemDetail, listItemResults } from "../src/dashboard/data.js";
import { itemPage, runPage } from "../src/dashboard/pages.js";
import { getRunDetail } from "../src/dashboard/data.js";
import { buildReports, reportCsv } from "../src/dashboard/reports.js";
import {
  closeLedger,
  createRun,
  getItem,
  insertBenchmarkItems,
  insertItem,
  insertSetItems,
  listEvents,
  listOutcomes,
  openLedger,
  setItemStatus,
  writeOutcome,
  type Ledger,
} from "../src/ledger/db.js";
import { buildFacts } from "../src/report/facts.js";
import { renderReport } from "../src/report/template.js";
import { runNight } from "../src/night.js";
import { ITEM_ID, makeHarness } from "./fakes/crew-harness.js";

const NIGHT = "night-2026-12-18";
const NIGHT_2 = "night-2026-12-19";

let dir: string;
let ledger: Ledger;
let clock = "2026-12-10T10:00:00.000Z";

beforeAll(() => {
  process.env.GIT_AUTHOR_NAME = "t";
  process.env.GIT_AUTHOR_EMAIL = "t@example.com";
  process.env.GIT_COMMITTER_NAME = "t";
  process.env.GIT_COMMITTER_EMAIL = "t@example.com";
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "requeue-"));
  clock = "2026-12-10T10:00:00.000Z";
  ledger = openLedger(join(dir, "l.db"), { now: () => clock });
  createRun(ledger, "scout", "test");
  createRun(ledger, NIGHT, "night");
});
afterEach(() => {
  closeLedger(ledger);
  rmSync(dir, { recursive: true, force: true });
});

function item(id: string, status: "kept" | "rejected" | "queued", reason: string | null = null, extra: Record<string, string> = {}): void {
  insertItem(ledger, { id, runId: "scout", ruleKey: "js:S1", file: `src/${id}.js`, issueKeys: [`k-${id}`], severity: "MAJOR", baseSha: "abc", ...extra });
  if (status === "queued") return;
  writeOutcome(ledger, { itemId: id, attempt: 1, verdict: status === "kept" ? "KEEP" : "REJECT", reasonCode: reason }, { runId: NIGHT });
  setItemStatus(ledger, id, status);
}

describe("requeueRejected", () => {
  it("links a fresh queued item to each rejected live item only", () => {
    item("a", "rejected", "TEST_FAIL");
    item("b", "kept");
    item("c", "queued");
    item("a-copy", "rejected", "LINT_FAIL", { benchOf: "a", benchLabel: "l", benchArm: "with" });
    item("d", "rejected", "BUILD_FAIL");
    item("e", "rejected", "BUILD_FAIL");
    insertBenchmarkItems(ledger, ["d"]);
    insertSetItems(ledger, "hard", ["e"]);
    const res = requeueRejected(ledger);
    expect(res.items).toEqual([{ from: "a", to: "a-r1", ruleKey: "js:S1", file: "src/a.js", previousReason: "TEST_FAIL" }]);
    expect(res.runId).toMatch(/^requeue-\d+$/);
    expect(getItem(ledger, "a-r1")).toMatchObject({
      status: "queued",
      retryOf: "a",
      baseSha: null,
      benchOf: null,
      ruleKey: "js:S1",
      file: "src/a.js",
      issueKeys: ["k-a"],
      severity: "MAJOR",
      runId: res.runId,
    });
    expect(ledger.db.prepare("SELECT kind FROM runs WHERE run_id = ?").get(res.runId)).toEqual({ kind: "test" });
    expect(listEvents(ledger, res.runId!).map((e) => [e.type, e.itemId, e.detail])).toEqual([
      ["requeued", "a-r1", { from: "a", to: "a-r1", previousReason: "TEST_FAIL" }],
    ]);
    expect(getItem(ledger, "a")).toMatchObject({ status: "rejected", retryOf: null });
    expect(listOutcomes(ledger, "a")).toHaveLength(1);
    expect(getItem(ledger, "d-r1")).toBeUndefined();
    expect(getItem(ledger, "e-r1")).toBeUndefined();
    expect(getItem(ledger, "a-copy-r1")).toBeUndefined();
  });

  it("is idempotent", () => {
    item("a", "rejected", "TEST_FAIL");
    expect(requeueRejected(ledger).items).toHaveLength(1);
    const runs = ledger.db.prepare("SELECT COUNT(*) AS n FROM runs").get();
    const second = requeueRejected(ledger);
    expect(second).toEqual({ runId: null, items: [] });
    expect(ledger.db.prepare("SELECT COUNT(*) AS n FROM items").get()).toEqual({ n: 2 });
    expect(ledger.db.prepare("SELECT COUNT(*) AS n FROM runs").get()).toEqual(runs);
  });

  it("caps with limit, oldest first, and the rest follow later", () => {
    for (const id of ["a", "b", "c"]) item(id, "rejected", "TEST_FAIL");
    expect(requeueRejected(ledger, { limit: 2 }).items.map((i) => i.to)).toEqual(["a-r1", "b-r1"]);
    expect(requeueRejected(ledger, { limit: 2 }).items.map((i) => i.to)).toEqual(["c-r1"]);
    expect(requeueRejected(ledger, { limit: 0 }).items).toEqual([]);
  });

  it("writes nothing on a dry run", () => {
    item("a", "rejected", null);
    const res = requeueRejected(ledger, { dryRun: true });
    expect(res).toEqual({ runId: null, items: [{ from: "a", to: "a-r1", ruleKey: "js:S1", file: "src/a.js", previousReason: null }] });
    expect(getItem(ledger, "a-r1")).toBeUndefined();
    expect(ledger.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE run_id LIKE 'requeue-%'").get()).toEqual({ n: 0 });
  });

  it("numbers the retry of a retry from the root original", () => {
    item("a", "rejected", "TEST_FAIL");
    requeueRejected(ledger);
    writeOutcome(ledger, { itemId: "a-r1", attempt: 1, verdict: "REJECT", reasonCode: "LINT_FAIL" }, { runId: NIGHT_2 });
    setItemStatus(ledger, "a-r1", "rejected");
    const res = requeueRejected(ledger);
    expect(res.items).toEqual([{ from: "a-r1", to: "a-r2", ruleKey: "js:S1", file: "src/a.js", previousReason: "LINT_FAIL" }]);
    expect(getItem(ledger, "a-r2")?.retryOf).toBe("a-r1");
  });

  it("migrates an old ledger and repeats safely", () => {
    const path = join(dir, "old.db");
    const old = openLedger(path);
    old.db.exec("ALTER TABLE items DROP COLUMN retry_of");
    closeLedger(old);
    const again = openLedger(path);
    closeLedger(again);
    const third = openLedger(path);
    expect(third.db.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('items') WHERE name = 'retry_of'").get()).toEqual({ n: 1 });
    closeLedger(third);
  });

  it("prints a table", () => {
    const text = formatRequeueTable([{ from: "a", to: "a-r1", ruleKey: "js:S1", file: "src/a.js", previousReason: null }]);
    expect(text.split("\n")[0]).toMatch(/^original\s+rule\s+file\s+previous reason\s+new id$/);
    expect(text.split("\n")[1]).toMatch(/^a\s+js:S1\s+src\/a\.js\s+-\s+a-r1$/);
  });
});

describe("retries in reports and the dashboard", () => {
  function seedRetries(): void {
    item("a", "rejected", "TEST_FAIL");
    item("b", "rejected", "BUILD_FAIL");
    requeueRejected(ledger);
    clock = "2026-12-19T20:00:00.000Z";
    createRun(ledger, NIGHT_2, "night");
    writeOutcome(ledger, { itemId: "a-r1", attempt: 1, verdict: "KEEP" }, { runId: NIGHT_2 });
    setItemStatus(ledger, "a-r1", "kept");
    writeOutcome(ledger, { itemId: "b-r1", attempt: 1, verdict: "REJECT", reasonCode: "LINT_FAIL" }, { runId: NIGHT_2 });
    setItemStatus(ledger, "b-r1", "rejected");
  }

  it("counts retries in the morning report", () => {
    seedRetries();
    const facts = buildFacts(ledger, NIGHT_2, "o/r");
    expect(facts.retries).toEqual([
      { itemId: "a-r1", retryOf: "a", previousReason: "TEST_FAIL", kept: true, reason: null },
      { itemId: "b-r1", retryOf: "b", previousReason: "BUILD_FAIL", kept: false, reason: "LINT_FAIL" },
    ]);
    const text = renderReport(facts, null);
    expect(text).toContain("## Retries of earlier failures: kept 1 of 2");
    expect(text).toContain("- a-r1 (retry of a): was TEST_FAIL, now KEEP");
    expect(text).toContain("- b-r1 (retry of b): was BUILD_FAIL, now REJECT (LINT_FAIL)");
    expect(renderReport(buildFacts(ledger, NIGHT, "o/r"), null)).not.toContain("Retries of earlier failures");
  });

  it("shows the retry link on the item page, the run table, the CSV and the chat item", () => {
    seedRetries();
    const detail = getItemDetail(ledger, "a-r1", null)!;
    expect(detail.item.retryOf).toBe("a");
    expect(detail.retried).toMatchObject({ id: "a", verdict: "REJECT", reasonCode: "TEST_FAIL" });
    expect(getItemDetail(ledger, "a", null)!.retries).toMatchObject([{ id: "a-r1", verdict: "KEEP" }]);
    const page = String(itemPage(detail).body);
    expect(page).toContain('href="/items/a"');
    expect(page).toContain("Retry of");
    expect(String(itemPage(getItemDetail(ledger, "a", null)!).body)).toContain('href="/items/a-r1"');

    const run = getRunDetail(ledger, NIGHT_2, null)!;
    expect(run.items.find((i) => i.id === "a-r1")?.retryOf).toBe("a");
    expect(String(runPage(run).body)).toContain("retry of");

    const csv = reportCsv(buildReports(ledger, "o/r", { from: null, to: null }, NIGHT_2));
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toContain("item id,retry of,rule");
    expect(lines.find((l) => l.includes(",a-r1,"))).toContain(",a-r1,a,js:S1,");

    expect(listItemResults(ledger, { kinds: ["night"] }).find((r) => r.id === "a-r1")?.retryOf).toBe("a");
    const chat = runChatTool({ ledger, repo: "o/r" } as never, "get_item", { itemId: "a-r1" }) as { item: { retryOf: string } };
    expect(chat.item.retryOf).toBe("a");
  });
});

describe("a retry in the night run", () => {
  it("starts at attempt 1 and is dispatched, leaving the original alone", async () => {
    const h = makeHarness();
    const crewAt = (iso: string) => {
      let now = Date.parse(iso);
      return { ...h.crew, nowMs: () => now, sleep: async (ms: number) => void (now += ms) };
    };
    const sonar = {
      ...h.sonar,
      async pullRequestAnalysis() {
        const sha = h.remoteBranchSha(`debt-crew/${ITEM_ID}-r1`);
        return sha === null ? null : { commitSha: sha, analysisDate: "", gateStatus: "OK" };
      },
    };
    const run = (iso: string, argv: string[]) =>
      runNight({
        argv: ["--config", h.configPath, ...argv],
        env: h.env,
        repoRoot: h.repoRoot,
        clients: { github: h.github, sonar },
        crew: crewAt(iso),
        listProcesses: async () => "",
        out: () => {},
      });
    await run("2026-12-17T10:00:00Z", ["--run-id", "test-a", "--until", "22:00", "--max-items", "0"]);
    h.withLedger((l) => {
      writeOutcome(l, { itemId: ITEM_ID, attempt: 1, verdict: "REJECT", reasonCode: "TEST_FAIL" }, { runId: "test-a" });
      setItemStatus(l, ITEM_ID, "rejected");
    });
    const made = h.withLedger((l) => requeueRejected(l));
    expect(made.items.map((i) => i.to)).toEqual([`${ITEM_ID}-r1`]);
    await run("2026-12-17T10:30:00Z", ["--run-id", "test-b", "--until", "22:00", "--max-items", "1"]);
    h.withLedger((l) => {
      expect(getItem(l, `${ITEM_ID}-r1`)).toMatchObject({ status: "kept", retryOf: ITEM_ID });
      expect(listOutcomes(l, `${ITEM_ID}-r1`).map((o) => o.attempt)).toEqual([1]);
      expect(listOutcomes(l, ITEM_ID)).toHaveLength(1);
      expect(getItem(l, ITEM_ID)?.status).toBe("rejected");
    });
  }, 90_000);
});
