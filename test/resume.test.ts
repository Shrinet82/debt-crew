import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ATTEMPT_STEPS } from "../src/crew/attempt.js";
import { closeLedger, listOutcomes, listSteps, openLedger } from "../src/ledger/db.js";
import { countSideEffects } from "./fakes/attempt-deps.js";

vi.setConfig({ testTimeout: 30_000 });

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const child = join(root, "test/fakes/attempt-child.mjs");
let dist: string;
let work: string;

function runChild(env: Record<string, string>) {
  return spawnSync(process.execPath, [child], {
    env: {
      ...process.env,
      DEBT_CREW_CRASH_AT: "",
      DEBT_CREW_FAIL_AT: "",
      DEBT_CREW_DIST: dist,
      DEBT_CREW_FAKE_DIR: work,
      DEBT_CREW_LEDGER: join(work, "ledger.db"),
      ...env,
    },
    encoding: "utf8",
  });
}

beforeAll(() => {
  const cache = join(root, "node_modules", ".cache");
  mkdirSync(cache, { recursive: true });
  dist = mkdtempSync(join(cache, "dc-dist-"));
  const tsc = spawnSync(
    process.execPath,
    [join(root, "node_modules/typescript/bin/tsc"), "--outDir", dist],
    { cwd: root, encoding: "utf8" },
  );
  if (tsc.status !== 0) throw new Error(`tsc failed: ${tsc.stdout}${tsc.stderr}`);
  mkdirSync(join(dist, "ledger"), { recursive: true });
  cpSync(join(root, "src/ledger/schema.sql"), join(dist, "ledger/schema.sql"));
  // The build sits under node_modules/.cache so it resolves the project's dependencies.
  cpSync(join(root, "package.json"), join(dist, "package.json"));
}, 120_000);

afterAll(() => {
  rmSync(dist, { recursive: true, force: true });
});

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "dc-work-"));
});

function readLedger() {
  const ledger = openLedger(join(work, "ledger.db"));
  const steps = listSteps(ledger, "item-1", 1);
  const outcomes = listOutcomes(ledger, "item-1");
  closeLedger(ledger);
  return { steps, outcomes };
}

describe.each([
  ["fixed", "fixed:after_side_effect"],
  ["pushed", "pushed:after_side_effect"],
  ["verdict", "verdict:after_side_effect"],
  ["fixed", "fixed:before"],
])("crash then resume (%s, %s)", (crashed, point) => {
  it("repeats only the crashed step", () => {
    const first = runChild({ DEBT_CREW_CRASH_AT: point });
    expect(first.signal).toBe("SIGKILL");

    const second = runChild({});
    expect(second.status, second.stderr).toBe(0);

    const { steps, outcomes } = readLedger();
    expect(steps.map((s) => s.step)).toEqual([...ATTEMPT_STEPS]);
    for (const s of steps) expect(["done", "skipped"]).toContain(s.status);

    const expectedTwice = point.endsWith(":before") ? 0 : 1;
    for (const step of ATTEMPT_STEPS) {
      const count = countSideEffects(work, step);
      expect(count).toBeLessThanOrEqual(2);
      if (step === crashed) expect(count).toBe(expectedTwice === 1 ? 2 : 1);
      else expect(count).toBe(1);
    }
    expect(outcomes).toHaveLength(1);
  });
});

describe("failure then crash", () => {
  it("never runs pushed when local_checks failed", () => {
    const env = { DEBT_CREW_FAIL_AT: "local_checks" };
    const first = runChild({ ...env, DEBT_CREW_CRASH_AT: "local_checks:after_side_effect" });
    expect(first.signal).toBe("SIGKILL");
    const second = runChild(env);
    expect(second.status, second.stderr).toBe(0);
    expect(countSideEffects(work, "pushed")).toBe(0);
    const { steps, outcomes } = readLedger();
    expect(steps.find((s) => s.step === "pushed")!.status).toBe("skipped");
    expect(outcomes).toHaveLength(1);
  });
});
