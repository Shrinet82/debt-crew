import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getRunDetail, listEvents } from "../src/dashboard/data.js";
import { runPage } from "../src/dashboard/pages.js";
import { usagePage } from "../src/dashboard/usage-page.js";
import { buildUsage } from "../src/dashboard/usage.js";
import { closeLedger, createRun, insertItem, itemsWorkedInRun, openLedger, recordEvent, writeOutcome, type Ledger } from "../src/ledger/db.js";

const NIGHT = "night-2026-12-18";
const COPIES = ["x-after-trial1-with", "y-after-trial1-with", "z-after-trial1-with"];

describe("a night that closes out bench copies and works two live items", () => {
  let dir: string;
  let ledger: Ledger;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "closeout-"));
    mkdirSync(join(dir, ".nightshift"));
    ledger = openLedger(join(dir, ".nightshift", "ledger.sqlite"));
    createRun(ledger, NIGHT, "night");
    createRun(ledger, "test-bench-b1", "test");
    for (const id of ["live1", "live2"]) insertItem(ledger, { id, runId: NIGHT, ruleKey: "ts:S1", file: `src/${id}.ts`, issueKeys: [id] });
    for (const id of COPIES) insertItem(ledger, { id, runId: "test-bench-b1", ruleKey: "ts:S1", file: `src/${id}.ts`, issueKeys: [id] });
    writeOutcome(ledger, { itemId: "live1", attempt: 1, verdict: "KEEP" }, { linesChanged: 1, prNumber: 3 });
    writeOutcome(ledger, { itemId: "live2", attempt: 1, verdict: "REJECT", reasonCode: "TEST_FAIL" }, { linesChanged: 2 });
    for (const id of COPIES) {
      recordEvent(ledger, { runId: NIGHT, type: "closeout", itemId: id, attempt: 0 });
      recordEvent(ledger, { runId: NIGHT, type: "human_decision", itemId: id, attempt: 0 });
    }
  });
  afterAll(() => {
    closeLedger(ledger);
    rmSync(dir, { recursive: true, force: true });
  });

  it("counts only the items with an attempt of 1 or more as worked", () => {
    expect(itemsWorkedInRun(ledger, NIGHT).sort()).toEqual(["live1", "live2"]);
  });

  it("lists exactly the worked items and keeps the copies in a closed-out list", () => {
    const d = getRunDetail(ledger, NIGHT, null);
    expect(d?.items.map((i) => i.id).sort()).toEqual(["live1", "live2"]);
    expect(d?.run.tried).toBe(2);
    expect(d?.closedOut.map((i) => i.id)).toEqual(COPIES);
  });

  it("shows the closeouts in a collapsed panel apart from the items", () => {
    const d = getRunDetail(ledger, NIGHT, null)!;
    const text = String(runPage(d).body);
    expect(text).toContain("Closed out in this run (3)");
    expect(text).toContain('<details class="card closed-out"');
    expect(text).not.toMatch(/<details[^>]*\bopen\b/);
    const items = text.slice(0, text.indexOf('<details class="card closed-out"'));
    for (const c of COPIES) expect(items).not.toContain(c);
  });

  it("leaves the panel out when nothing was only closed out", () => {
    const d = { ...getRunDetail(ledger, NIGHT, null)!, closedOut: [] };
    expect(String(runPage(d).body)).not.toContain("Closed out in this run");
  });

  it("leaves closeout events out of the timeline when asked", () => {
    const all = listEvents(ledger, { runId: NIGHT, limit: 100 });
    const worked = listEvents(ledger, { runId: NIGHT, minAttempt: 1, limit: 100 });
    expect(all.length).toBeGreaterThan(worked.length);
    expect(worked.some((e) => e.type === "closeout")).toBe(false);
  });

  it("lays the usage page out as KPIs, per agent, two chart rows, then top spenders", () => {
    const body = String(usagePage(buildUsage(ledger, "live")).body);
    const order = ['class="kpis"', "Per agent", "Tokens per run", "Tokens per attempt", "Cost per kept fix", "Fixer budget per run", "Top spenders"].map((s) => body.indexOf(s));
    expect(order.every((n) => n >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(body.match(/class="row2 grow min200"/g)).toHaveLength(2);
    expect(body).not.toContain("row3");
  });
});
