import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PullRequestInfo } from "../src/clients/github.js";
import type { StepContext } from "../src/crew/attempt.js";
import {
  closeLedger,
  createRun,
  finishStep,
  getStep,
  insertItem,
  listEvents,
  listMemoryOutcomes,
  openLedger,
  writeOutcome,
  type Json,
  type Ledger,
} from "../src/ledger/db.js";
import { importHumanDecisions } from "../src/memory/decisions.js";
import { readOutcomeDetail, scrubError } from "../src/memory/detail.js";

const OLD_SCHEMA = `
CREATE TABLE runs (run_id TEXT PRIMARY KEY, kind TEXT NOT NULL, started_utc TEXT NOT NULL, ended_utc TEXT);
CREATE TABLE outcomes (
  item_id TEXT NOT NULL, attempt INTEGER NOT NULL, verdict TEXT NOT NULL,
  reason_code TEXT, human_decision TEXT, PRIMARY KEY (item_id, attempt)
);
INSERT INTO outcomes (item_id, attempt, verdict, reason_code) VALUES ('a', 1, 'KEEP', NULL), ('b', 1, 'REJECT', 'TEST_FAIL');
`;

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function columnsOf(db: Database.Database): string[] {
  return (db.prepare("PRAGMA table_info(outcomes)").all() as { name: string }[]).map((c) => c.name);
}

describe("outcome migration", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "mig-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("keeps rows, adds null columns and sets user_version", () => {
    const path = join(dir, "old.db");
    const old = new Database(path);
    old.exec(OLD_SCHEMA);
    old.close();
    const ledger = openLedger(path);
    expect(ledger.db.pragma("user_version", { simple: true })).toBe(1);
    const rows = ledger.db.prepare("SELECT * FROM outcomes ORDER BY item_id").all() as Record<string, unknown>[];
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ item_id: "b", verdict: "REJECT", reason_code: "TEST_FAIL", diff: null, run_id: null });
    expect(columnsOf(ledger.db)).toEqual(expect.arrayContaining(["run_id", "diff", "detail_error", "decided_utc"]));
    closeLedger(ledger);
  });

  it("skips a column that already exists", () => {
    const path = join(dir, "partial.db");
    const old = new Database(path);
    old.exec(OLD_SCHEMA);
    old.exec("ALTER TABLE outcomes ADD COLUMN diff TEXT");
    old.close();
    const ledger = openLedger(path);
    expect(columnsOf(ledger.db).filter((c) => c === "diff")).toHaveLength(1);
    closeLedger(ledger);
  });

  it("is a no-op the second time and with two connections", () => {
    const path = join(dir, "old.db");
    const old = new Database(path);
    old.exec(OLD_SCHEMA);
    old.close();
    const first = openLedger(path);
    const second = openLedger(path);
    expect(second.db.pragma("user_version", { simple: true })).toBe(1);
    expect(columnsOf(second.db)).toHaveLength(columnsOf(first.db).length);
    closeLedger(first);
    closeLedger(second);
    const third = openLedger(path);
    expect(third.db.prepare("SELECT COUNT(*) AS n FROM outcomes").get()).toEqual({ n: 2 });
    closeLedger(third);
  });

  it("gives a brand-new ledger the columns and version 1", () => {
    const ledger = openLedger(join(dir, "new.db"));
    expect(ledger.db.pragma("user_version", { simple: true })).toBe(1);
    expect(columnsOf(ledger.db)).toContain("issue_messages");
    closeLedger(ledger);
  });
});

describe("memory", () => {
  let dir: string;
  let repo: string;
  let base: string;
  let fix: string;
  let ledger: Ledger;

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "mem-")));
    repo = join(dir, "repo");
    execFileSync("git", ["init", "-b", "main", repo]);
    sh(repo, "config", "user.email", "t@example.com");
    sh(repo, "config", "user.name", "T");
    writeFileSync(join(repo, "a.ts"), "one\ntwo\nthree\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-m", "init");
    base = sh(repo, "rev-parse", "HEAD");
    writeFileSync(join(repo, "a.ts"), "one\n2\nthree\n");
    sh(repo, "commit", "-am", "fix");
    fix = sh(repo, "rev-parse", "HEAD");
    let tick = 0;
    ledger = openLedger(join(dir, "l.db"), {
      now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString(),
    });
    createRun(ledger, "night-1", "night");
    insertItem(ledger, { id: "i1", runId: "night-1", ruleKey: "r:S1", file: "a.ts", baseSha: base });
  });

  afterEach(() => {
    closeLedger(ledger);
    rmSync(dir, { recursive: true, force: true });
  });

  function ctxWith(steps: Record<string, Json>): StepContext {
    for (const [step, result] of Object.entries(steps)) {
      finishStep(ledger, { itemId: "i1", attempt: 1, step }, "done", result);
    }
    return {
      itemId: "i1",
      attempt: 1,
      ledger,
      runId: "night-1",
      prior: (s) => getStep(ledger, { itemId: "i1", attempt: 1, step: s })?.result ?? null,
    };
  }

  const claimed = { ok: true, issues: [{ key: "k", rule: "r:S1", file: "a.ts", line: 2, message: "bad two" }] };

  it("writeOutcome fills nulls on a second write and never changes the verdict", () => {
    writeOutcome(ledger, { itemId: "i1", attempt: 1, verdict: "KEEP", reasonCode: null });
    const created = (ledger.db.prepare("SELECT created_utc FROM outcomes").get() as { created_utc: string }).created_utc;
    writeOutcome(ledger, { itemId: "i1", attempt: 1, verdict: "REJECT", reasonCode: "X" }, { diff: "d1", prNumber: 5 });
    writeOutcome(ledger, { itemId: "i1", attempt: 1, verdict: "REJECT" }, { diff: "d2", file: "a.ts" });
    expect(ledger.db.prepare("SELECT * FROM outcomes").get()).toMatchObject({
      verdict: "KEEP",
      reason_code: null,
      diff: "d1",
      pr_number: 5,
      file: "a.ts",
      created_utc: created,
    });
  });

  it("a failed detail read is filled by a replay", async () => {
    const ctx = ctxWith({ claimed, fixed: { ok: true, sha: "0000000000000000000000000000000000000000" } });
    const bad = await readOutcomeDetail(ctx, repo);
    expect(bad.diff).toBeNull();
    expect(bad.detailError).toContain("diff");
    writeOutcome(ledger, { itemId: "i1", attempt: 1, verdict: "KEEP" }, bad);
    const good = await readOutcomeDetail(ctxWith({ fixed: { ok: true, sha: fix } }), repo);
    writeOutcome(ledger, { itemId: "i1", attempt: 1, verdict: "KEEP" }, good);
    const row = ledger.db.prepare("SELECT diff, context FROM outcomes").get() as { diff: string; context: string };
    expect(row.diff).toContain("+2");
    expect(row.context).toContain("two");
  });

  it("reads the diff, context, messages and step numbers", async () => {
    const ctx = ctxWith({
      claimed,
      fixed: { ok: true, sha: fix },
      local_checks: { ok: true, linesChanged: 2 },
      pr_opened: { ok: true, number: 9 },
    });
    const d = await readOutcomeDetail(ctx, repo);
    expect(d).toMatchObject({
      runId: "night-1",
      ruleKey: "r:S1",
      file: "a.ts",
      linesChanged: 2,
      prNumber: 9,
      detailError: null,
      issueMessages: JSON.stringify(["bad two"]),
    });
    expect(d.diff).toContain("-two");
    expect(d.context).toContain("2  two");
  });

  it("cuts long diffs and contexts", async () => {
    writeFileSync(join(repo, "a.ts"), `${"x".repeat(9000)}\n`);
    sh(repo, "commit", "-am", "big");
    const big = sh(repo, "rev-parse", "HEAD");
    const d = await readOutcomeDetail(ctxWith({ claimed, fixed: { ok: true, sha: big } }), repo);
    expect(d.diff?.length).toBe(6000);
  });

  it("gives a null diff when step 3 made no commit", async () => {
    const d = await readOutcomeDetail(ctxWith({ claimed, fixed: { ok: false, reasonCode: "TIRION_NO_CHANGE" } }), repo);
    expect(d.diff).toBeNull();
    expect(d.detailError).toBeNull();
    expect(d.context).toContain("two");
  });

  it("reports a git error without throwing", async () => {
    const d = await readOutcomeDetail(ctxWith({ claimed, fixed: { ok: true, sha: fix } }), join(dir, "missing"));
    expect(d.diff).toBeNull();
    expect(d.context).toBeNull();
    expect(d.detailError).toContain("diff");
    expect(d.ruleKey).toBe("r:S1");
  });

  it("redacts tokens in errors", () => {
    const text = scrubError(new Error("failed https://x:ghp_abc123@github.com Bearer sekret"));
    expect(text).not.toContain("ghp_abc123");
    expect(text).not.toContain("sekret");
  });

  it("lists only outcomes with a diff from night and test runs", () => {
    writeOutcome(ledger, { itemId: "i1", attempt: 1, verdict: "KEEP" }, { diff: "d", runId: "night-1" });
    writeOutcome(ledger, { itemId: "i1", attempt: 2, verdict: "KEEP" }, { runId: "night-1" });
    writeOutcome(ledger, { itemId: "i1", attempt: 3, verdict: "KEEP" }, { diff: "d", runId: "demo-1" });
    writeOutcome(ledger, { itemId: "i1", attempt: 4, verdict: "KEEP" }, { diff: "d", runId: "test-1" });
    expect(listMemoryOutcomes(ledger).map((o) => o.attempt)).toEqual([1, 4]);
  });

  describe("decision import", () => {
    const pr = (over: Partial<PullRequestInfo>): PullRequestInfo => ({
      number: 7,
      state: "open",
      merged: false,
      labels: [],
      head: "debt-crew/i1",
      ...over,
    });
    const fake = (prs: PullRequestInfo[] | Error) => ({
      findPullRequestsByHead: async () => {
        if (prs instanceof Error) throw prs;
        return prs;
      },
    });
    const decisionOf = () =>
      (ledger.db.prepare("SELECT human_decision, decided_utc FROM outcomes").get() as {
        human_decision: string | null;
        decided_utc: string | null;
      });
    const eventTypes = () => listEvents(ledger, "night-2").map((e) => e.type);

    beforeEach(() => {
      writeOutcome(ledger, { itemId: "i1", attempt: 1, verdict: "KEEP" }, { prNumber: 7 });
    });

    it("records merged and does not duplicate the event", async () => {
      expect(await importHumanDecisions(ledger, fake([pr({ state: "closed", merged: true })]), "night-2")).toBe(1);
      expect(decisionOf().human_decision).toBe("merged");
      expect(decisionOf().decided_utc).not.toBeNull();
      expect(await importHumanDecisions(ledger, fake([pr({ state: "closed", merged: true })]), "night-2")).toBe(0);
      expect(eventTypes().filter((t) => t === "human_decision")).toHaveLength(1);
    });

    it("records closed without merge", async () => {
      await importHumanDecisions(ledger, fake([pr({ state: "closed" })]), "night-2");
      expect(decisionOf().human_decision).toBe("closed");
    });

    it("does nothing for an open pull request or none found", async () => {
      await importHumanDecisions(ledger, fake([pr({})]), "night-2");
      await importHumanDecisions(ledger, fake([]), "night-2");
      expect(decisionOf().human_decision).toBeNull();
      expect(eventTypes()).toEqual([]);
    });

    it("ignores a crew-closed REJECT", async () => {
      ledger.db.prepare("DELETE FROM outcomes").run();
      writeOutcome(ledger, { itemId: "i1", attempt: 1, verdict: "REJECT" }, { prNumber: 7 });
      await importHumanDecisions(ledger, fake([pr({ state: "closed" })]), "night-2");
      expect(decisionOf().human_decision).toBeNull();
    });

    it("uses the final attempt only", async () => {
      writeOutcome(ledger, { itemId: "i1", attempt: 2, verdict: "REJECT" });
      await importHumanDecisions(ledger, fake([pr({ state: "closed", merged: true })]), "night-2");
      expect(decisionOf().human_decision).toBeNull();
    });

    it("writes decision_import_failed on a GitHub error and returns", async () => {
      expect(await importHumanDecisions(ledger, fake(new Error("down")), "night-2")).toBe(0);
      expect(eventTypes()).toEqual(["decision_import_failed"]);
      expect(decisionOf().human_decision).toBeNull();
    });
  });
});
