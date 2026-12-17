import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeLedger,
  createRun,
  getItem,
  finishStep,
  getItemRunId,
  getStep,
  insertItem,
  interruptRunning,
  listEvents,
  listOutcomes,
  listSteps,
  openLedger,
  recordEvent,
  recordOutcome,
  startStep,
  type Ledger,
} from "../src/ledger/db.js";

const key = { itemId: "i1", attempt: 1, step: "fixed" };

describe("ledger", () => {
  let dir: string;
  let ledger: Ledger;
  let tick: number;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ledger-"));
    tick = 0;
    ledger = openLedger(join(dir, "l.db"), {
      now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString(),
    });
  });

  afterEach(() => {
    closeLedger(ledger);
    rmSync(dir, { recursive: true, force: true });
  });

  it("opens in WAL mode with a busy timeout", () => {
    expect(ledger.db.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(ledger.db.pragma("busy_timeout", { simple: true })).toBe(5000);
  });

  it("reopening an existing file is safe", () => {
    createRun(ledger, "r1", "test");
    const again = openLedger(join(dir, "l.db"));
    expect(again.db.prepare("SELECT COUNT(*) AS n FROM runs").get()).toEqual({ n: 1 });
    closeLedger(again);
  });

  it("rejects an unknown run kind", () => {
    expect(() =>
      ledger.db
        .prepare("INSERT INTO runs (run_id, kind, started_utc) VALUES ('x', 'bogus', 't')")
        .run(),
    ).toThrow();
  });

  it("creates items and looks up their run", () => {
    createRun(ledger, "r1", "night");
    createRun(ledger, "r1", "night");
    insertItem(ledger, { id: "i1", runId: "r1", ruleKey: "k", file: "f", issueKeys: ["a"] });
    insertItem(ledger, { id: "i1", runId: "r1", ruleKey: "k", file: "f" });
    expect(getItemRunId(ledger, "i1")).toBe("r1");
    expect(getItemRunId(ledger, "nope")).toBeNull();
  });

  it("returns undefined for an unknown step", () => {
    expect(getStep(ledger, key)).toBeUndefined();
  });

  it("startStep sets running and first_started_utc only once", () => {
    startStep(ledger, key);
    const first = getStep(ledger, key)!;
    expect(first.status).toBe("running");
    expect(first.firstStartedUtc).toBe("2026-01-01T00:00:00.000Z");
    interruptRunning(ledger, "night");
    startStep(ledger, key);
    const second = getStep(ledger, key)!;
    expect(second.status).toBe("running");
    expect(second.firstStartedUtc).toBe(first.firstStartedUtc);
    expect(second.interruptedCount).toBe(1);
  });

  it("finishStep stores the result and status", () => {
    startStep(ledger, key);
    finishStep(ledger, key, "done", { ok: true });
    const row = getStep(ledger, key)!;
    expect(row.status).toBe("done");
    expect(row.result).toEqual({ ok: true });
    expect(row.finishedUtc).not.toBeNull();
    finishStep(ledger, { ...key, step: "pushed" }, "skipped", { why: "x" });
    expect(getStep(ledger, { ...key, step: "pushed" })!.status).toBe("skipped");
    expect(listSteps(ledger, "i1", 1).map((s) => s.step)).toEqual(["fixed", "pushed"]);
  });

  it("interruptRunning counts only for night runs and returns the rows", () => {
    startStep(ledger, key);
    startStep(ledger, { ...key, step: "pushed" });
    finishStep(ledger, { ...key, step: "pushed" }, "done", null);
    const chaos = interruptRunning(ledger, "chaos");
    expect(chaos).toHaveLength(1);
    expect(chaos[0]).toMatchObject({ step: "fixed", status: "interrupted", interruptedCount: 0 });
    startStep(ledger, key);
    const night = interruptRunning(ledger, "night");
    expect(night[0]).toMatchObject({ status: "interrupted", interruptedCount: 1 });
    expect(getStep(ledger, key)!.interruptedCount).toBe(1);
    expect(getStep(ledger, { ...key, step: "pushed" })!.status).toBe("done");
    expect(interruptRunning(ledger, "night")).toEqual([]);
  });

  it("recordOutcome is idempotent", () => {
    recordOutcome(ledger, { itemId: "i1", attempt: 1, verdict: "kept", reasonCode: "ok" });
    recordOutcome(ledger, { itemId: "i1", attempt: 1, verdict: "rejected" });
    expect(listOutcomes(ledger, "i1")).toEqual([
      { itemId: "i1", attempt: 1, verdict: "kept", reasonCode: "ok", humanDecision: null },
    ]);
  });

  it("records and lists events by run in order", () => {
    recordEvent(ledger, { runId: "r1", type: "a", detail: { n: 1 } });
    recordEvent(ledger, { runId: "r2", type: "other" });
    recordEvent(ledger, { runId: "r1", type: "b", itemId: "i1", attempt: 2, step: "s" });
    const events = listEvents(ledger, "r1");
    expect(events.map((e) => e.type)).toEqual(["a", "b"]);
    expect(events[0]!.detail).toEqual({ n: 1 });
    expect(events[1]).toMatchObject({ itemId: "i1", attempt: 2, step: "s", detail: null });
  });
});

describe("severity column", () => {
  it("is added to a ledger created without it", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const Database = (await import("better-sqlite3")).default;
    const dir = mkdtempSync(join(tmpdir(), "dc-sev-"));
    const old = new Database(join(dir, "l.sqlite"));
    old.exec("CREATE TABLE items (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, rule_key TEXT NOT NULL, file TEXT NOT NULL, issue_keys TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'queued', base_sha TEXT)");
    old.close();
    const ledger = openLedger(join(dir, "l.sqlite"));
    createRun(ledger, "r1", "test");
    insertItem(ledger, { id: "i1", runId: "r1", ruleKey: "k", file: "f", severity: "MAJOR" });
    expect(getItem(ledger, "i1")?.severity).toBe("MAJOR");
    closeLedger(ledger);
  });
});
