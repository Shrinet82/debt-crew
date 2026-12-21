import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runChatTool } from "../src/agents/crew-chat.js";
import { effectiveRepairRounds } from "../src/adapt/effective.js";
import { adaptationHeadline, formatAdaptationTable } from "../src/adapt/format.js";
import { decideAdaptation, decideFromEvidence, formatDecision, lessonsRule, repairRule, REPAIR_ADOPT_MIN } from "../src/adapt/gate.js";
import { configSchema } from "../src/config.js";
import { adaptPage } from "../src/dashboard/adapt-page.js";
import { navEntries } from "../src/dashboard/html.js";
import { closeLedger, getAdaptation, listAdaptations, listEvents, openLedger, type Ledger } from "../src/ledger/db.js";

let dir: string;
let ledger: Ledger;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "adapt-"));
  ledger = openLedger(join(dir, "l.sqlite"), { now: () => "2026-12-01T10:00:00.000Z" });
});

afterEach(() => {
  closeLedger(ledger);
  rmSync(dir, { recursive: true, force: true });
});

const repairEvidence = (n: number, low: number, high: number) => ({ verdict: null, effect: 0.5, ciLow: low, ciHigh: high, n });

describe("repairRule", () => {
  it("adopts with repair1-like numbers: 15 of 32, interval 29.1% to 65.3%", () => {
    expect(repairRule(32, 0.291, 0.653).status).toBe("adopted");
  });
  it("rejects when the upper bound is below the minimum", () => {
    expect(repairRule(40, 0.0, REPAIR_ADOPT_MIN - 0.01).status).toBe("rejected");
  });
  it("stays a candidate when the interval spans the minimum", () => {
    expect(repairRule(30, 0.05, 0.4).status).toBe("candidate");
    expect(repairRule(30, REPAIR_ADOPT_MIN, 0.4).status).toBe("candidate");
  });
  it("stays a candidate under 15 replays, even with a clear interval", () => {
    expect(repairRule(14, 0.3, 0.9).status).toBe("candidate");
    expect(repairRule(14, 0, 0.05).status).toBe("candidate");
    expect(repairRule(15, 0.3, 0.9).status).toBe("adopted");
    expect(repairRule(0, null, null).status).toBe("candidate");
  });
});

describe("lessonsRule", () => {
  it("maps the existing verdicts", () => {
    expect(lessonsRule("memory_helps").status).toBe("adopted");
    expect(lessonsRule("harm_signal").status).toBe("rejected");
    expect(lessonsRule("inconclusive").status).toBe("candidate");
    expect(lessonsRule("not_testable").status).toBe("candidate");
  });
});

describe("decideFromEvidence", () => {
  it("records the decision with its evidence and an adaptation_decided event", () => {
    const d = decideFromEvidence(ledger, "repair", "repair1", repairEvidence(32, 0.291, 0.653));
    expect(d).toMatchObject({ status: "adopted", repeated: false });
    expect(getAdaptation(ledger, "repair", "repair1")).toMatchObject({ n: 32, ciLow: 0.291, ciHigh: 0.653, evidenceLabel: "repair1" });
    const events = ledger.db.prepare("SELECT detail FROM events WHERE type = 'adaptation_decided'").all();
    expect(events).toHaveLength(1);
  });

  it("is idempotent per kind and label", () => {
    decideFromEvidence(ledger, "repair", "repair1", repairEvidence(32, 0.291, 0.653));
    const again = decideFromEvidence(ledger, "repair", "repair1", repairEvidence(32, 0.0, 0.05));
    expect(again).toMatchObject({ status: "adopted", repeated: true });
    expect(listAdaptations(ledger)).toHaveLength(1);
    expect(ledger.db.prepare("SELECT COUNT(*) AS c FROM events WHERE type = 'adaptation_decided'").get()).toEqual({ c: 1 });
  });

  it("decides lessons from the verdict", () => {
    const e = { verdict: "inconclusive", effect: 1, ciLow: -5, ciHigh: 7, n: 12 };
    expect(decideFromEvidence(ledger, "lessons", "hard3", e).status).toBe("candidate");
    expect(decideFromEvidence(ledger, "lessons", "hard4", { ...e, verdict: "memory_helps" }).status).toBe("adopted");
    expect(formatDecision("lessons", "hard3", decideAdaptation(ledger, "lessons", "hard3"))).toContain("already decided");
  });

  it("leaves prompt_hint as a stub that records nothing", () => {
    expect(decideAdaptation(ledger, "prompt_hint", "x")).toMatchObject({ status: "candidate", adaptation: null });
    expect(listAdaptations(ledger)).toHaveLength(0);
  });
});

describe("migration", () => {
  it("is safe to repeat", () => {
    decideFromEvidence(ledger, "repair", "repair1", repairEvidence(32, 0.291, 0.653));
    const path = join(dir, "l.sqlite");
    const again = openLedger(path);
    const third = openLedger(path);
    expect(listAdaptations(third)).toHaveLength(1);
    closeLedger(again);
    closeLedger(third);
  });
});

describe("effectiveRepairRounds", () => {
  it("is 0 without adoption, the config value with it, and the config value when adoption is not required", () => {
    expect(effectiveRepairRounds(ledger, { maxRounds: 2, requireAdoption: true })).toBe(0);
    expect(effectiveRepairRounds(ledger, { maxRounds: 2, requireAdoption: false })).toBe(2);
    decideFromEvidence(ledger, "repair", "r0", repairEvidence(32, 0.0, 0.05));
    expect(effectiveRepairRounds(ledger, { maxRounds: 2, requireAdoption: true })).toBe(0);
    decideFromEvidence(ledger, "repair", "repair1", repairEvidence(32, 0.291, 0.653));
    expect(effectiveRepairRounds(ledger, { maxRounds: 2, requireAdoption: true })).toBe(2);
    expect(effectiveRepairRounds(ledger, { maxRounds: 0, requireAdoption: true })).toBe(0);
  });

  it("leaves requireAdoption absent by default, meaning true", () => {
    const base = {
      target: { repo: "o/r", installCmd: "i", buildCmd: "b", testCmd: "t", lintCmd: "l" },
      sonar: { org: "o", targetProjectKey: "p" },
      tirion: { bin: "/bin/x", profile: "p", model: "m" },
    };
    expect(configSchema.parse(base).repair).toEqual({ maxRounds: 1 });
    expect(configSchema.parse({ ...base, repair: { requireAdoption: false } }).repair).toEqual({ maxRounds: 1, requireAdoption: false });
  });
});

describe("views", () => {
  const seed = (): void => {
    decideFromEvidence(ledger, "repair", "repair1", repairEvidence(32, 0.291, 0.653));
    decideFromEvidence(ledger, "lessons", "hard3", { verdict: "inconclusive", effect: 2, ciLow: -4, ciHigh: 8, n: 12 });
  };

  it("builds the headline and table from data", () => {
    seed();
    const rows = listAdaptations(ledger);
    expect(adaptationHeadline(rows)).toBe("1 change adopted, lessons kept as candidate (inconclusive)");
    expect(adaptationHeadline([])).toBe("No adaptations recorded.");
    expect(formatAdaptationTable(rows)).toContain("repair1");
    expect(formatAdaptationTable([])).toBe("No adaptations recorded.\n");
  });

  it("renders the /adapt page timeline, newest first", () => {
    seed();
    const page = adaptPage(listAdaptations(ledger));
    const text = String(page.body);
    expect(page.active).toBe("adapt");
    expect(text).toContain("1 change adopted, lessons kept as candidate (inconclusive)");
    expect(text).toContain("only when a pre-registered benchmark shows the change helps");
    expect(text).toContain("adopted");
    expect(text).toContain('href="/bench"');
    expect(text).toContain("ival");
    expect(text.indexOf("hard3")).toBeLessThan(text.indexOf("repair1"));
    expect(String(adaptPage([]).body)).toContain("No adaptations recorded.");
  });

  it("puts Self-improvement in the sidebar after Benchmarks", () => {
    const keys = navEntries(null).map((e) => e.key);
    expect(keys.indexOf("adapt")).toBe(keys.indexOf("bench") + 1);
  });

  it("get_adaptations returns the rows", () => {
    seed();
    const out = runChatTool({ ledger, repo: "o/r" }, "get_adaptations") as { rows: { evidenceLabel: string; status: string }[] };
    expect(out.rows.map((r) => [r.evidenceLabel, r.status])).toEqual([
      ["hard3", "candidate"],
      ["repair1", "adopted"],
    ]);
    expect(listEvents(ledger, "none")).toEqual([]);
  });
});
