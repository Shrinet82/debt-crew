import { appendFileSync, chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import type { StepContext } from "../src/crew/attempt.js";
import type { CrewEnv } from "../src/crew/env.js";
import { createRealDeps } from "../src/crew/steps.js";
import {
  claimItem,
  closeLedger,
  getFixerState,
  getItem,
  insertItem,
  listEvents,
  listOutcomes,
  listSteps,
  openLedger,
  startStep,
  type Json,
} from "../src/ledger/db.js";
import { runNight, startupRepair, type NightOptions } from "../src/night.js";
import {
  FILE,
  ITEM_ID,
  RULE,
  makeHarness,
  type Harness,
  type HarnessOptions,
} from "./fakes/crew-harness.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

beforeAll(() => {
  process.env.GIT_AUTHOR_NAME = "t";
  process.env.GIT_AUTHOR_EMAIL = "t@example.com";
  process.env.GIT_COMMITTER_NAME = "t";
  process.env.GIT_COMMITTER_EMAIL = "t@example.com";
});

const T = 90_000;
type Tirion = NonNullable<CrewEnv["runTirion"]>;

function goodTirion(launches: string[]): Tirion {
  return async (opts) => {
    launches.push(opts.worktree);
    appendFileSync(join(opts.worktree, FILE), "// edit\n");
    return {
      exitCode: 0,
      signal: null,
      elapsedMs: 50_000,
      result: { final_text: "done", usage: { total_tokens: 5000 } },
    };
  };
}

const fastFailure: Tirion = async () => ({ exitCode: 75, signal: null, elapsedMs: 1, result: null });

const events = (h: Harness, runId: string) => h.withLedger((l) => listEvents(l, runId));
const ofType = (h: Harness, runId: string, type: string) =>
  events(h, runId).filter((e) => e.type === type);

async function scouted(options: HarnessOptions = {}): Promise<Harness> {
  const h = makeHarness(options);
  await h.run(["--max-items", "0"]);
  return h;
}

function nightRun(h: Harness, iso: string, extra: Partial<NightOptions> = {}, argv: string[] = []) {
  let clock = Date.parse(iso);
  return runNight({
    argv: ["--config", h.configPath, "--run-id", "night-2026-12-17", "--max-items", "1", ...argv],
    env: h.env,
    repoRoot: h.repoRoot,
    clients: { github: h.github, sonar: h.sonar },
    crew: {
      ...h.crew,
      nowMs: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    },
    listProcesses: async () => "",
    out: () => {},
    ...extra,
  });
}

const NIGHT_TIME = "2026-12-17T23:30:00Z";

async function deckOf(h: Harness, extra: Partial<CrewEnv>, runTirion?: Tirion) {
  const deps = createRealDeps({
    config: loadConfig(h.configPath, h.env),
    repoRoot: h.repoRoot,
    dataDir: join(h.repoRoot, ".nightshift"),
    workDir: h.workDir,
    github: h.github,
    sonar: h.sonar,
    ...h.crew,
    ...(runTirion ? { runTirion } : {}),
    ...extra,
  });
  return deps;
}

function context(ledger: StepContext["ledger"], attempt = 1, prior?: StepContext["prior"]): StepContext {
  return {
    itemId: ITEM_ID,
    attempt,
    ledger,
    runId: "test-1",
    prior: prior ?? (() => null),
  };
}

describe("budget", () => {
  it("starts no new item once runsPerNight launches are used", async () => {
    const h = await scouted({ runsPerNight: 2 });
    h.withLedger((l) => {
      const baseSha = getItem(l, ITEM_ID)?.baseSha;
      for (const id of ["x2", "x3"]) {
        insertItem(l, { id, runId: "test-1", ruleKey: RULE, file: FILE, issueKeys: ["K1"], baseSha });
      }
    });
    const launches: string[] = [];
    h.crew.runTirion = goodTirion(launches);
    expect(await h.run(["--max-items", "5"])).toBe(0);
    expect(launches).toHaveLength(2);
    h.withLedger((l) => {
      expect(getItem(l, "x3")?.status).toBe("queued");
      expect(listSteps(l, "x3", 1)).toEqual([]);
      expect(getFixerState(l, "test-1").runsUsed).toBe(2);
    });
    expect(ofType(h, "test-1", "process_exited")).toHaveLength(2);
  }, T);

  it("does not count a replayed stored result", async () => {
    const h = await scouted();
    const launches: string[] = [];
    const deps = await deckOf(h, {}, goodTirion(launches));
    await h.withLedgerAsync(async (l) => {
      const ctx = context(l);
      await deps.claimed(ctx);
      await deps.worktree(ctx);
      await deps.fixed(ctx);
      await deps.fixed(ctx);
      expect(launches).toHaveLength(1);
      expect(getFixerState(l, "test-1").runsUsed).toBe(1);
    });
  }, T);

  it("ends a claimed item with BUDGET_SPENT without launching Tirion", async () => {
    const h = await scouted();
    const launches: string[] = [];
    h.crew.runTirion = goodTirion(launches);
    h.withLedger((l) => {
      claimItem(l, ITEM_ID);
      l.db.prepare("INSERT INTO fixer_state (run_id, runs_used) VALUES ('test-1', 15)").run();
    });
    expect(await h.run(["--max-items", "1"])).toBe(0);
    expect(launches).toEqual([]);
    h.withLedger((l) => {
      expect(listOutcomes(l, ITEM_ID)[0]).toMatchObject({ verdict: "REJECT", reasonCode: "BUDGET_SPENT" });
      expect(getItem(l, ITEM_ID)?.status).toBe("rejected");
    });
  }, T);
});

describe("circuit breaker", () => {
  it("stops the fixer after two fast zero-usage launches in a row", async () => {
    const h = await scouted();
    const deps = await deckOf(h, {}, fastFailure);
    await h.withLedgerAsync(async (l) => {
      const ctx = context(l);
      await deps.claimed(ctx);
      await deps.worktree(ctx);
      expect((await deps.fixed(ctx)).result).toEqual({ ok: false, reasonCode: "TIRION_FAILED" });
      expect(getFixerState(l, "test-1")).toEqual({ runsUsed: 2, stoppedReason: "circuit_breaker" });
      const needs = listEvents(l, "test-1").filter((e) => e.type === "needs_you");
      expect(needs).toHaveLength(1);
      expect(needs[0]?.detail).toBe(
        "The fixer failed twice in a row within a minute; it may have hit a usage limit or lost its sign-in.",
      );
      expect((await deps.fixed(context(l, 2))).result).toEqual({ ok: false, reasonCode: "BUDGET_SPENT" });
    });
  }, T);

  it("does not stop after a fast run followed by a normal one", async () => {
    const h = await scouted();
    const launches: string[] = [];
    const normal = goodTirion(launches);
    let call = 0;
    const deps = await deckOf(h, {}, async (opts) => (++call === 1 ? fastFailure(opts) : normal(opts)));
    await h.withLedgerAsync(async (l) => {
      const ctx = context(l);
      await deps.claimed(ctx);
      await deps.worktree(ctx);
      expect((await deps.fixed(ctx)).result).toMatchObject({ ok: true });
      expect(getFixerState(l, "test-1")).toEqual({ runsUsed: 2, stoppedReason: null });
      expect(listEvents(l, "test-1").some((e) => e.type === "needs_you")).toBe(false);
    });
  }, T);
});

describe("crash loop", () => {
  function repairLedger(count: number) {
    const dir = mkdtempSync(join(tmpdir(), "dc-crash-"));
    const ledger = openLedger(join(dir, "l.sqlite"));
    startStep(ledger, { itemId: "a", attempt: 1, step: "fixed" });
    ledger.db.prepare("UPDATE steps SET interrupted_count = ?").run(count);
    return ledger;
  }

  it("writes CRASH_LOOP on a night run when the count reaches 2", async () => {
    const ledger = repairLedger(1);
    await startupRepair(ledger, "night-1", "night", "/w", async () => "", () => {});
    expect(listOutcomes(ledger, "a")).toEqual([
      { itemId: "a", attempt: 1, verdict: "REJECT", reasonCode: "CRASH_LOOP", humanDecision: null },
    ]);
    expect(listEvents(ledger, "night-1")).toEqual([]);
    closeLedger(ledger);
  });

  it("leaves a night step below 2 to resume", async () => {
    const ledger = repairLedger(0);
    await startupRepair(ledger, "night-1", "night", "/w", async () => "", () => {});
    expect(listOutcomes(ledger, "a")).toEqual([]);
    expect(listEvents(ledger, "night-1")).toHaveLength(1);
    closeLedger(ledger);
  });

  it("never writes CRASH_LOOP on other run kinds", async () => {
    for (const kind of ["test", "chaos", "demo"] as const) {
      const ledger = repairLedger(2);
      await startupRepair(ledger, `${kind}-1`, kind, "/w", async () => "", () => {});
      expect(listOutcomes(ledger, "a")).toEqual([]);
      closeLedger(ledger);
    }
  });

  it("sends the item to closeout without launching Tirion", async () => {
    const h = await scouted();
    const launches: string[] = [];
    h.crew.runTirion = goodTirion(launches);
    h.withLedger((l) => {
      claimItem(l, ITEM_ID);
      startStep(l, { itemId: ITEM_ID, attempt: 1, step: "fixed" });
      l.db.prepare("UPDATE steps SET interrupted_count = 1").run();
    });
    expect(await nightRun(h, NIGHT_TIME)).toBe(0);
    expect(launches).toEqual([]);
    h.withLedger((l) => {
      expect(listOutcomes(l, ITEM_ID)[0]).toMatchObject({ verdict: "REJECT", reasonCode: "CRASH_LOOP" });
      expect(getItem(l, ITEM_ID)?.status).toBe("rejected");
    });
    expect(ofType(h, "night-2026-12-17", "closeout")).toHaveLength(1);
  }, T);
});

describe("stopped between", () => {
  it("is written when the last start never exited, using the last event time", async () => {
    const h = await scouted();
    h.withLedger((l) => {
      const add = l.db.prepare("INSERT INTO events (ts_utc, run_id, type) VALUES (?, 'old', ?)");
      add.run("2026-01-01T00:00:00.000Z", "process_started");
      add.run("2026-01-01T00:05:30.000Z", "heartbeat");
    });
    await h.run(["--max-items", "0"]);
    const found = ofType(h, "test-1", "stopped_between");
    expect(found).toHaveLength(1);
    const detail = found[0]?.detail as { from: string; to: string };
    expect(detail.from).toBe("2026-01-01T00:05:30.000Z");
    expect(Date.parse(detail.to)).toBeGreaterThan(Date.parse(detail.from));
  }, T);

  it("is not written after a clean exit", async () => {
    const h = await scouted();
    await h.run(["--max-items", "0"]);
    expect(ofType(h, "test-1", "stopped_between")).toEqual([]);
  }, T);
});

describe("process_started detail", () => {
  it("holds the first line of the Tirion version", async () => {
    const h = makeHarness();
    await h.run(["--max-items", "0"]);
    const bin = join(h.root, "versioned.sh");
    writeFileSync(bin, "#!/bin/sh\necho 'tirion 1.2.3'\necho second\n");
    chmodSync(bin, 0o755);
    const withBin = makeHarness({ tirionBin: bin });
    await withBin.run(["--max-items", "0"]);
    expect((ofType(withBin, "test-1", "process_started")[0]?.detail as { tirionVersion: string }).tirionVersion).toBe(
      "tirion 1.2.3",
    );
    expect((ofType(h, "test-1", "process_started")[0]?.detail as { tirionVersion: string }).tirionVersion).toBe(
      "unknown",
    );
  }, T);
});

describe("heartbeat", () => {
  it("beats with the in-flight item and step, and stops before process_exited", async () => {
    const h = await scouted();
    const handlers: { fn: (() => void) | null; ms: number; cleared: number } = { fn: null, ms: 0, cleared: 0 };
    const beatDuring: Tirion = async (opts) => {
      handlers.fn?.();
      return goodTirion([])(opts);
    };
    h.crew.runTirion = beatDuring;
    const code = await nightRun(h, NIGHT_TIME, {
      heartbeatMs: 7,
      heartbeatTimers: {
        setInterval: (fn, ms) => {
          handlers.fn = fn;
          handlers.ms = ms;
          return {};
        },
        clearInterval: () => {
          handlers.cleared++;
        },
      },
    });
    expect(code).toBe(0);
    expect(handlers.ms).toBe(7);
    expect(handlers.cleared).toBe(1);
    const all = events(h, "night-2026-12-17");
    const beats = all.filter((e) => e.type === "heartbeat");
    expect(beats).toHaveLength(1);
    expect(beats[0]?.detail).toEqual({ queued: 0, inFlightItem: ITEM_ID, step: "fixed" });
    expect(all.at(-1)?.type).toBe("process_exited");
  }, T);

  it("reports null when nothing is in flight", async () => {
    const h = await scouted();
    let beat: (() => void) | null = null;
    await nightRun(h, NIGHT_TIME, {
      heartbeatTimers: {
        setInterval: (fn) => {
          beat = fn;
          return {};
        },
        clearInterval: () => {},
      },
    }, ["--max-items", "0"]);
    expect(beat).not.toBeNull();
    expect(ofType(h, "night-2026-12-17", "heartbeat")).toEqual([]);
  }, T);
});

describe("step deadlines", () => {
  const prior = (sonar: Json): StepContext["prior"] => (step) => {
    if (step === "pr_opened") return { ok: true, number: 1 };
    if (step === "pushed") return { ok: true, sha: "abc" };
    if (step === "sonar_checked") return sonar;
    if (step === "local_checks") {
      return { ok: true, buildExit: 0, testExit: 0, lintExit: 0, filesChanged: 1, linesChanged: 1, outOfScopeFiles: [] };
    }
    return { ok: true };
  };

  it("does not start step 3 after attemptCutoff", async () => {
    const launches: string[] = [];
    const h = await scouted();
    const now = (h.crew.nowMs as () => number)();
    const deps = await deckOf(
      h,
      { window: { drainBy: new Date(now + 60_000), attemptCutoff: new Date(now - 1) } },
      goodTirion(launches),
    );
    await h.withLedgerAsync(async (l) => {
      const ctx = context(l);
      await deps.claimed(ctx);
      await deps.worktree(ctx);
      expect((await deps.fixed(ctx)).result).toEqual({ ok: false, reasonCode: "WINDOW_END" });
      expect(launches).toEqual([]);
      expect(getFixerState(l, "test-1").runsUsed).toBe(0);
    });
  }, T);

  it("ends step 7 at drainBy with WINDOW_END, not SONAR_TIMEOUT", async () => {
    const h = await scouted({ neverAnalysed: true });
    const now = (h.crew.nowMs as () => number)();
    const cut = await deckOf(h, { window: { drainBy: new Date(now + 60_000), attemptCutoff: null } });
    const own = await deckOf(h, { window: { drainBy: new Date(now + 3 * 3_600_000), attemptCutoff: null } });
    const none = await deckOf(h, {});
    await h.withLedgerAsync(async (l) => {
      const ctx = context(l, 1, prior(null));
      const early = await cut.sonar_checked(ctx);
      expect(early.result).toMatchObject({ timedOut: true, windowEnd: true });
      const later = await own.sonar_checked(ctx);
      expect(later.result).toMatchObject({ timedOut: true, windowEnd: false });
      const plain = await none.sonar_checked(ctx);
      expect(plain.result).toMatchObject({ timedOut: true, windowEnd: false });
      const verdict = (r: Json) => cut.verdict(context(l, 1, prior(r)));
      expect((await verdict(early.result)).result).toEqual({ verdict: "REJECT", reason_code: "WINDOW_END" });
      expect((await verdict(later.result)).result).toEqual({ verdict: "REJECT", reason_code: "SONAR_TIMEOUT" });
    });
  }, T);
});
