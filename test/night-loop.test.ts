import { beforeAll, describe, expect, it } from "vitest";
import type { SonarApi } from "../src/crew/env.js";
import { claimItem, getItem, listEvents, listOutcomes } from "../src/ledger/db.js";
import { runNight } from "../src/night.js";
import { ITEM_ID, makeHarness, originalIssue, type Harness } from "./fakes/crew-harness.js";

beforeAll(() => {
  process.env.GIT_AUTHOR_NAME = "t";
  process.env.GIT_AUTHOR_EMAIL = "t@example.com";
  process.env.GIT_COMMITTER_NAME = "t";
  process.env.GIT_COMMITTER_EMAIL = "t@example.com";
});

const T = 90_000;
const MIN = 60_000;

function runAt(h: Harness, iso: string, argv: string[], sonar?: SonarApi) {
  let clock = Date.parse(iso);
  const sleeps: number[] = [];
  const crew = {
    ...h.crew,
    nowMs: () => clock,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      clock += ms;
    },
  };
  const code = runNight({
    argv: ["--config", h.configPath, ...argv],
    env: h.env,
    repoRoot: h.repoRoot,
    clients: { github: h.github, sonar: sonar ?? h.sonar },
    crew,
    listProcesses: async () => "",
    out: () => {},
  });
  return { code, sleeps };
}

function countingSonar(h: Harness, issues: SonarApi["searchIssues"] extends (...a: never[]) => infer R ? Awaited<R> : never) {
  const state = { searches: 0 };
  const sonar: SonarApi = {
    ...h.sonar,
    async searchIssues() {
      state.searches++;
      return issues;
    },
  };
  return { state, sonar };
}

const eventTypes = (h: Harness, runId: string) => h.withLedger((l) => listEvents(l, runId).map((e) => e.type));

describe("night loop", () => {
  it("writes nothing for a night run started before its window", async () => {
    const h = makeHarness();
    const { code } = runAt(h, "2026-12-17T10:00:00Z", ["--run-id", "night-2026-12-17"]);
    expect(await code).toBe(0);
    expect(eventTypes(h, "night-2026-12-17")).toEqual([]);
    expect(h.withLedger((l) => l.db.prepare("SELECT COUNT(*) AS n FROM runs").get())).toEqual({ n: 0 });
  }, T);

  it("logs an item attempted in a later run under that run", async () => {
    const h = makeHarness();
    await runAt(h, "2026-12-17T10:00:00Z", ["--run-id", "test-a", "--until", "22:00", "--max-items", "0"]).code;
    expect(h.withLedger((l) => getItem(l, ITEM_ID)?.runId)).toBe("test-a");
    expect(await runAt(h, "2026-12-17T10:30:00Z", ["--run-id", "test-b", "--until", "22:00", "--max-items", "1"]).code).toBe(0);
    const a = eventTypes(h, "test-a");
    const b = eventTypes(h, "test-b");
    expect(a).not.toContain("step_done");
    expect(a).not.toContain("closeout");
    expect(b).toContain("step_done");
    expect(b).toContain("closeout");
    h.withLedger((l) => {
      expect(getItem(l, ITEM_ID)).toMatchObject({ runId: "test-a", status: "kept", severity: "MAJOR" });
      expect(listOutcomes(l, ITEM_ID)).toHaveLength(1);
    });
  }, T);

  it("starts no new item after the cutoff but closes the in-flight one", async () => {
    const h = makeHarness();
    await runAt(h, "2026-12-17T10:00:00Z", ["--run-id", "test-a", "--until", "22:00", "--max-items", "0"]).code;
    // 06:00 IST is after the 05:59 cutoff (06:25 drain, 60 s Tirion, 20 min Sonar, 5 min margin).
    const late = "2026-12-18T00:30:00Z";
    expect(await runAt(h, late, ["--run-id", "night-2026-12-17"]).code).toBe(0);
    expect(h.withLedger((l) => getItem(l, ITEM_ID)?.status)).toBe("queued");
    expect(eventTypes(h, "night-2026-12-17").at(-2)).toBe("window_end");
    h.withLedger((l) => claimItem(l, ITEM_ID));
    expect(await runAt(h, late, ["--run-id", "night-2026-12-17"]).code).toBe(0);
    expect(h.withLedger((l) => getItem(l, ITEM_ID)?.status)).toBe("rejected");
    expect(h.withLedger((l) => listOutcomes(l, ITEM_ID)[0]?.reasonCode)).toBe("WINDOW_END");
    expect(eventTypes(h, "night-2026-12-17")).toContain("closeout");
  }, T);

  it("polls an empty queue every 15 minutes until the cutoff, then ends the window", async () => {
    const h = makeHarness();
    const { state, sonar } = countingSonar(h, []);
    const { code, sleeps } = runAt(h, "2026-12-17T23:30:00Z", ["--run-id", "night-2026-12-17"], sonar);
    expect(await code).toBe(0);
    const types = eventTypes(h, "night-2026-12-17");
    expect(types.filter((t) => t === "queue_empty")).toHaveLength(4);
    expect(state.searches).toBe(4);
    expect(sleeps).toEqual([15 * MIN, 15 * MIN, 15 * MIN, 14 * MIN]);
    expect(types.slice(-2)).toEqual(["window_end", "process_exited"]);
  }, T);

  it("runs the scout again while fewer than 5 items are queued", async () => {
    const h = makeHarness();
    await runAt(h, "2026-12-17T10:00:00Z", ["--run-id", "test-a", "--until", "22:00", "--max-items", "0"]).code;
    h.withLedger((l) => {
      for (const id of ["x1", "x2"]) {
        l.db.prepare("INSERT INTO items (id, run_id, rule_key, file) VALUES (?, 'test-a', 'r', 'f')").run(id);
      }
    });
    const { state, sonar } = countingSonar(h, [originalIssue]);
    await runAt(h, "2026-12-17T10:30:00Z", ["--run-id", "test-b", "--until", "22:00", "--max-items", "0"], sonar).code;
    expect(state.searches).toBe(1);
    h.withLedger((l) => {
      for (const id of ["x3", "x4"]) {
        l.db.prepare("INSERT INTO items (id, run_id, rule_key, file) VALUES (?, 'test-a', 'r', 'f')").run(id);
      }
    });
    await runAt(h, "2026-12-17T10:30:00Z", ["--run-id", "test-c", "--until", "22:00", "--max-items", "0"], sonar).code;
    expect(state.searches).toBe(1);
  }, T);

  it("rejects a test run without --until", async () => {
    const h = makeHarness();
    expect(await runAt(h, "2026-12-17T10:00:00Z", ["--run-id", "test-z"]).code).toBe(78);
  }, T);
});
