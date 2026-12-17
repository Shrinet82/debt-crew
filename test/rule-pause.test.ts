import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { runAttempt } from "../src/crew/attempt.js";
import { createRealDeps } from "../src/crew/steps.js";
import { getItem, listEvents, listOutcomes, listSteps, type Ledger } from "../src/ledger/db.js";
import { runNight } from "../src/night.js";
import { ITEM_ID, RULE, makeHarness } from "./fakes/crew-harness.js";

beforeAll(() => {
  process.env.GIT_AUTHOR_NAME = "t";
  process.env.GIT_AUTHOR_EMAIL = "t@example.com";
  process.env.GIT_COMMITTER_NAME = "t";
  process.env.GIT_COMMITTER_EMAIL = "t@example.com";
});

const T = 90_000;
const MIN = 60_000;

function seedRejections(l: Ledger, runId: string, createdMs: number): void {
  for (let i = 0; i < 3; i++) {
    l.db
      .prepare(
        `INSERT INTO outcomes (item_id, attempt, verdict, reason_code, run_id, rule_key, created_utc)
         VALUES (?, 1, 'REJECT', 'TEST_FAIL', ?, ?, ?)`,
      )
      .run(`seed${i}`, runId, RULE, new Date(createdMs + i).toISOString());
  }
}

describe("rule pause in the loop", () => {
  it("keeps paused items queued, waits, and resumes after the pause", async () => {
    const h = makeHarness();
    const start = Date.parse("2026-12-17T23:30:00Z");
    const runId = "night-2026-12-17";
    const sleeps: number[] = [];
    let clock = start;
    const crew = {
      ...h.crew,
      nowMs: () => clock,
      sleep: async (ms: number) => {
        sleeps.push(ms);
        clock += ms;
      },
    };
    const go = (max: string) =>
      runNight({
        argv: ["--config", h.configPath, "--run-id", runId, "--max-items", max],
        env: h.env,
        repoRoot: h.repoRoot,
        clients: { github: h.github, sonar: h.sonar },
        crew,
        listProcesses: async () => "",
        out: () => {},
      });
    expect(await go("0")).toBe(0);
    h.withLedger((l) => seedRejections(l, runId, start - 30 * MIN));
    expect(await go("1")).toBe(0);
    expect(sleeps[0]).toBe(15 * MIN);
    h.withLedger((l) => {
      const types = listEvents(l, runId).map((e) => e.type);
      expect(types.filter((t) => t === "rule_paused")).toHaveLength(1);
      expect(types.indexOf("queue_empty")).toBeGreaterThan(-1);
      expect(types.indexOf("queue_empty")).toBeLessThan(types.indexOf("step_done"));
      expect(getItem(l, ITEM_ID)?.status).toBe("kept");
    });
  }, T);
});

describe("claimed step race", () => {
  it("puts the item back to queued without a launch or an outcome", async () => {
    const h = makeHarness();
    await h.run(["--max-items", "0"]);
    let launches = 0;
    const now = (h.crew.nowMs as () => number)();
    const deps = createRealDeps({
      config: loadConfig(h.configPath, h.env),
      repoRoot: h.repoRoot,
      dataDir: join(h.repoRoot, ".nightshift"),
      workDir: h.workDir,
      github: h.github,
      sonar: h.sonar,
      ...h.crew,
      runTirion: async () => {
        launches++;
        throw new Error("must not launch");
      },
    });
    await h.withLedgerAsync(async (l) => {
      l.db.prepare("DELETE FROM outcomes").run();
      seedRejections(l, "test-1", now - MIN);
      const res = await runAttempt(l, deps, { itemId: ITEM_ID, attempt: 1, runId: "test-1" });
      expect(res.steps.claimed).toEqual({ ok: false, reasonCode: "RULE_PAUSED" });
      expect(getItem(l, ITEM_ID)?.status).toBe("queued");
      expect(listOutcomes(l, ITEM_ID)).toEqual([]);
      const skipped = listSteps(l, ITEM_ID, 1).filter((s) => s.status === "skipped").map((s) => s.step);
      expect(skipped).toEqual(expect.arrayContaining(["fixed", "verdict"]));
    });
    expect(launches).toBe(0);
  }, T);
});
