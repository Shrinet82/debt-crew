import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runChatTool } from "../src/agents/crew-chat.js";
import { benchRunId, copyId } from "../src/bench/bench.js";
import { repairCopyId } from "../src/bench/repair-replay.js";
import { finalResult, getItemDetail, listRuns } from "../src/dashboard/data.js";
import { itemPage, runsPage } from "../src/dashboard/pages.js";
import { closeLedger, createRun, insertItem, openLedger, recordEvent, startStep, writeOutcome, type Ledger } from "../src/ledger/db.js";
import { NIGHT_1, seedDashboardLedger } from "./fakes/dashboard-ledger.js";

const SCOUT = "test-b2";
const NIGHT_A = "night-2026-12-18";
const NIGHT_B = "night-2026-12-19";
const ITEM = "7be65c372a";
const PAIRS = "b3";
const REPAIR = "repair1";
const WITH_COPY = copyId(ITEM, PAIRS, "with");
const REPAIR_COPY = repairCopyId(ITEM, REPAIR);

let dir: string;
let ledger: Ledger;
let clock = "2026-12-10T10:00:00.000Z";
const at = (iso: string): void => {
  clock = iso;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "item-detail-"));
  clock = "2026-12-10T10:00:00.000Z";
  ledger = openLedger(join(dir, "l.db"), { now: () => clock });
});
afterEach(() => {
  closeLedger(ledger);
  rmSync(dir, { recursive: true, force: true });
});

/**
 * The live item is scouted in a test run, rejected in night A, and its repair is started in night B
 * (an event, no outcome yet). A with/without copy is rejected; the repair-replay copy is kept on attempt 2.
 */
function seed(): void {
  createRun(ledger, SCOUT, "test");
  insertItem(ledger, { id: ITEM, runId: SCOUT, ruleKey: "js:S1854", file: "src/lib/a.js" });

  at("2026-12-18T20:00:00.000Z");
  createRun(ledger, NIGHT_A, "night");
  writeOutcome(ledger, { itemId: ITEM, attempt: 1, verdict: "REJECT", reasonCode: "TEST_FAIL" }, { runId: NIGHT_A });

  at("2026-12-19T20:00:00.000Z");
  createRun(ledger, NIGHT_B, "night");
  startStep(ledger, { itemId: ITEM, attempt: 2, step: "fixed" });
  recordEvent(ledger, { runId: NIGHT_B, type: "step_started", itemId: ITEM, attempt: 2, step: "fixed" });

  at("2026-12-20T01:00:00.000Z");
  createRun(ledger, benchRunId(PAIRS), "test");
  insertItem(ledger, { id: WITH_COPY, runId: benchRunId(PAIRS), ruleKey: "js:S1854", file: "src/lib/a.js", benchOf: ITEM, benchLabel: PAIRS, benchArm: "with" });
  writeOutcome(ledger, { itemId: WITH_COPY, attempt: 1, verdict: "REJECT", reasonCode: "LINT_FAIL" }, { runId: benchRunId(PAIRS) });

  createRun(ledger, benchRunId(REPAIR), "test");
  insertItem(ledger, { id: REPAIR_COPY, runId: benchRunId(REPAIR), ruleKey: "js:S1854", file: "src/lib/a.js", benchOf: ITEM, benchLabel: REPAIR, benchArm: "repair" });
  writeOutcome(ledger, { itemId: REPAIR_COPY, attempt: 2, verdict: "KEEP" }, { runId: benchRunId(REPAIR) });
}

describe("item detail attribution and copies", () => {
  it("gives the scout run apart from the runs that worked each attempt", () => {
    seed();
    const d = getItemDetail(ledger, ITEM, null);
    expect(d?.item.scoutedIn).toBe(SCOUT);
    expect(d?.item.runId).toBe(NIGHT_A);
    expect(d?.attempts.map((a) => [a.attempt, a.runId, a.verdict])).toEqual([
      [1, NIGHT_A, "REJECT"],
      [2, NIGHT_B, null],
    ]);
    expect(d?.original).toBeNull();
  });

  it("lists an original's copies with their final verdicts, reasons and attempts", () => {
    seed();
    expect(getItemDetail(ledger, ITEM, null)?.copies).toEqual([
      { id: WITH_COPY, label: PAIRS, arm: "with", verdict: "REJECT", reasonCode: "LINT_FAIL", attempts: 1 },
      { id: REPAIR_COPY, label: REPAIR, arm: "repair", verdict: "KEEP", reasonCode: null, attempts: 2 },
    ]);
  });

  it("names a copy's original with the original's final verdict", () => {
    seed();
    const d = getItemDetail(ledger, REPAIR_COPY, null);
    expect(d?.original).toEqual({ id: ITEM, verdict: "REJECT", reasonCode: "TEST_FAIL", attempts: 1 });
    expect(d?.item).toMatchObject({ scoutedIn: benchRunId(REPAIR), runId: benchRunId(REPAIR), benchOf: ITEM });
    expect(d?.attempts.map((a) => [a.attempt, a.runId])).toEqual([[2, benchRunId(REPAIR)]]);
  });

  it("uses the scout run for an item no run has worked on", () => {
    createRun(ledger, SCOUT, "test");
    insertItem(ledger, { id: "fresh", runId: SCOUT, ruleKey: "r", file: "f.ts" });
    const d = getItemDetail(ledger, "fresh", null);
    expect(d?.item).toMatchObject({ runId: SCOUT, scoutedIn: SCOUT });
    expect(d?.copies).toEqual([]);
    expect(finalResult(undefined)).toEqual({ verdict: null, reasonCode: null, attempts: 0 });
  });

  it("get_item gives the model the same attribution and copies, and cites the runs", () => {
    seed();
    const r = runChatTool({ ledger, repo: null }, "get_item", { itemId: ITEM }) as {
      item: { scoutedIn: string };
      attempts: { runId: string | null }[];
      copies: { id: string; verdict: string }[];
    };
    expect(r.item.scoutedIn).toBe(SCOUT);
    expect(r.attempts.map((a) => a.runId)).toEqual([NIGHT_A, NIGHT_B]);
    expect(r.copies.map((c) => [c.id, c.verdict])).toEqual([
      [WITH_COPY, "REJECT"],
      [REPAIR_COPY, "KEEP"],
    ]);
    const copy = runChatTool({ ledger, repo: null }, "get_item", { itemId: REPAIR_COPY }) as { original: { id: string; verdict: string } };
    expect(copy.original).toEqual({ id: ITEM, verdict: "REJECT", reasonCode: "TEST_FAIL", attempts: 1 });
  });

  it("shows the scout run, the run per attempt, the copies and the original on the item page", () => {
    seed();
    const page = itemPage(getItemDetail(ledger, ITEM, null)!).body.value;
    expect(page).toContain(`<dt>Scouted in</dt><dd><a href="/runs/${SCOUT}">${SCOUT}</a></dd>`);
    expect(page).toContain(`<dt>Worked in run</dt><dd><a href="/runs/${NIGHT_A}">${NIGHT_A}</a></dd>`);
    expect(page).toContain(`<dt>Worked in run</dt><dd><a href="/runs/${NIGHT_B}">${NIGHT_B}</a></dd>`);
    expect(page).toContain("Bench and repair copies (2)");
    expect(page).toContain(`<a href="/items/${REPAIR_COPY}">${REPAIR_COPY}</a>`);
    expect(page).toContain("kept after repair");
    expect(page).toContain("<code>LINT_FAIL</code>");

    const copy = itemPage(getItemDetail(ledger, REPAIR_COPY, null)!).body.value;
    expect(copy).toContain(`<dt>Copy of</dt><dd><a href="/items/${ITEM}">${ITEM}</a>`);
    expect(copy).toMatch(/<dt>Original's final<\/dt><dd><span class="badge rejected">rejected<\/span> <code>TEST_FAIL<\/code><\/dd>/);
  });

  it("shows a dash for an attempt no run recorded", () => {
    createRun(ledger, SCOUT, "test");
    insertItem(ledger, { id: "orphan", runId: SCOUT, ruleKey: "r", file: "f.ts" });
    ledger.db.prepare("INSERT INTO steps (item_id, attempt, step, status) VALUES ('orphan', 1, 'fixed', 'running')").run();
    const d = getItemDetail(ledger, "orphan", null);
    expect(d?.attempts.map((a) => a.runId)).toEqual([null]);
    expect(itemPage(d!).body.value).toContain('<dt>Worked in run</dt><dd><span class="muted">–</span></dd>');
  });
});

describe("runs page repair counts", () => {
  it("has needed repair and kept after repair columns", () => {
    const seeded = seedDashboardLedger();
    const l = openLedger(seeded.path);
    try {
      const runs = listRuns(l);
      expect(runs.find((r) => r.runId === NIGHT_1)).toMatchObject({ repaired: 2, keptAfterRepair: 1 });
      const page = runsPage(runs).body.value;
      expect(page).toContain('<th class="num">needed repair</th>');
      expect(page).toContain('<th class="num">kept after repair</th>');
      expect(page).not.toContain(">repaired</th>");
    } finally {
      closeLedger(l);
      rmSync(seeded.dir, { recursive: true, force: true });
    }
  });
});
