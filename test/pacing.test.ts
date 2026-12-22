import { readFileSync, writeFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { listEvents } from "../src/ledger/db.js";
import { runNight } from "../src/night.js";
import { renderReport } from "../src/report/template.js";
import { buildFacts } from "../src/report/facts.js";
import { adaptPage, ADAPT_EXPLAINER, REPAIR_LATE_RULE_NOTE } from "../src/dashboard/adapt-page.js";
import type { Adaptation } from "../src/ledger/db.js";
import { FILE, makeHarness, originalIssue, type Harness } from "./fakes/crew-harness.js";

beforeAll(() => {
  process.env.GIT_AUTHOR_NAME = "t";
  process.env.GIT_AUTHOR_EMAIL = "t@example.com";
  process.env.GIT_COMMITTER_NAME = "t";
  process.env.GIT_COMMITTER_EMAIL = "t@example.com";
});

const T = 120_000;
const MIN = 60_000;
const RUN = "test-pace";

function setPacing(h: Harness, minutes?: number): void {
  const cfg = JSON.parse(readFileSync(h.configPath, "utf8")) as Record<string, unknown>;
  if (minutes !== undefined) cfg.window = { minutesBetweenItems: minutes };
  writeFileSync(h.configPath, JSON.stringify(cfg));
}

function threeIssues(h: Harness): void {
  const issues = [1, 2, 3].map((i) => ({ ...originalIssue, key: `K${i}`, rule: `javascript:S${i}`, file: FILE, line: i }));
  h.sonar.searchIssues = async () => issues;
}

async function runPaced(h: Harness, until: string, maxItems: number): Promise<{ sleeps: number[] }> {
  let clock = Date.parse("2026-12-17T10:00:00Z");
  const sleeps: number[] = [];
  const code = await runNight({
    argv: ["--config", h.configPath, "--run-id", RUN, "--until", until, "--max-items", String(maxItems)],
    env: h.env,
    repoRoot: h.repoRoot,
    clients: { github: h.github, sonar: h.sonar },
    crew: {
      ...h.crew,
      nowMs: () => clock,
      sleep: async (ms: number) => {
        sleeps.push(ms);
        clock += ms;
      },
    },
    listProcesses: async () => "",
    out: () => {},
  });
  expect(code).toBe(0);
  return { sleeps };
}

const paced = (h: Harness) =>
  h.withLedger((l) => listEvents(l, RUN).filter((e) => e.type === "paced_wait").map((e) => e.detail));

describe("pacing between items", () => {
  it("does not wait or record anything by default", async () => {
    const h = makeHarness();
    setPacing(h);
    threeIssues(h);
    await runPaced(h, "22:00", 3);
    expect(paced(h)).toEqual([]);
    const started = h.withLedger((l) => listEvents(l, RUN).find((e) => e.type === "process_started")?.detail);
    expect(started).toMatchObject({ minutesBetweenItems: 0 });
  }, T);

  it("waits between 3 items exactly twice and reports it", async () => {
    const h = makeHarness();
    setPacing(h, 10);
    threeIssues(h);
    const { sleeps } = await runPaced(h, "22:00", 10);
    expect(paced(h)).toEqual([
      { minutes: 10, reason: "configured pause between issues" },
      { minutes: 10, reason: "configured pause between issues" },
    ]);
    expect(sleeps.filter((s) => s === 10 * MIN)).toHaveLength(2);
    const facts = h.withLedger((l) => buildFacts(l, RUN, "o/r"));
    expect(facts.paced).toEqual({ minutes: 20, waits: 2 });
    expect(renderReport(facts, null)).toContain(
      "Paced run: the crew waited 20 minutes between issues by configuration (2 waits).",
    );
  }, T);

  it("shortens the wait at the attempt cutoff", async () => {
    const h = makeHarness();
    setPacing(h, 60);
    threeIssues(h);
    await runPaced(h, "16:26", 3);
    const waits = paced(h) as { minutes: number }[];
    expect(waits).toHaveLength(1);
    expect(waits[0]!.minutes).toBeGreaterThan(0);
    expect(waits[0]!.minutes).toBeLessThanOrEqual(30);
  }, T);

  it("does not wait after the last item", async () => {
    const h = makeHarness();
    setPacing(h, 10);
    await runPaced(h, "22:00", 5);
    expect(paced(h)).toEqual([]);
  }, T);

  it("does not wait between a first attempt and its repair", async () => {
    const h = makeHarness({ repairRounds: 1, prIssues: [originalIssue] });
    setPacing(h, 10);
    await runPaced(h, "22:00", 5);
    const attempts = h.withLedger((l) => l.db.prepare("SELECT MAX(attempt) AS a FROM outcomes").get()) as { a: number };
    expect(attempts.a).toBeGreaterThan(1);
    expect(paced(h)).toEqual([]);
  }, T);

  it("leaves the report line out when pacing was off", async () => {
    const h = makeHarness();
    setPacing(h);
    await runPaced(h, "22:00", 1);
    const facts = h.withLedger((l) => buildFacts(l, RUN, "o/r"));
    expect(facts.paced).toBeUndefined();
    expect(renderReport(facts, null)).not.toContain("Paced run");
  }, T);
});

describe("adapt page wording", () => {
  const row = (label: string, kind: Adaptation["kind"]): Adaptation => ({
    kind,
    name: "Repair loop",
    status: "adopted",
    decidedUtc: "2026-12-21T10:00:00Z",
    evidenceLabel: label,
    verdict: null,
    note: "ok",
    effect: 0.4,
    ciLow: 0.2,
    ciHigh: 0.6,
    n: 30,
  } as Adaptation);

  it("renders the new explainer and the repair note only for repair1", () => {
    const text = String(adaptPage([row("repair1", "repair")]).body);
    expect(text).toContain(ADAPT_EXPLAINER);
    expect(ADAPT_EXPLAINER).toBe("The crew changes how it works only when a benchmark passes a fixed rule.");
    expect(text).toContain(REPAIR_LATE_RULE_NOTE);
    expect(text).not.toContain("pre-registered");
    expect(String(adaptPage([row("repair2", "repair")]).body)).not.toContain(REPAIR_LATE_RULE_NOTE);
    expect(String(adaptPage([row("repair1", "lessons")]).body)).not.toContain(REPAIR_LATE_RULE_NOTE);
  });
});
