import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { closeLedger, openLedger, recordEvent } from "../src/ledger/db.js";
import { runNight } from "../src/night.js";
import { exportRun, readmeLine, toIst } from "../src/runlog.js";
import { makeHarness } from "./fakes/crew-harness.js";

function tmp(): string {
  return mkdtempSync(join(tmpdir(), "dc-runlog-"));
}

describe("exportRun", () => {
  it("writes UTC and IST times and redacts secrets", () => {
    const dir = tmp();
    const ledger = openLedger(join(dir, "l.sqlite"), { now: () => "2026-12-17T18:00:00.000Z" });
    recordEvent(ledger, { runId: "test-x", type: "note", itemId: "i1", attempt: 1, step: "s", detail: { msg: "tok-SECRET-1 here" } });
    const out = join(dir, "out");
    exportRun(ledger, "test-x", out, ["tok-SECRET-1"]);
    closeLedger(ledger);
    const lines = readFileSync(join(out, "events.jsonl"), "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    const row = JSON.parse(lines[0] as string);
    expect(row.ts_utc).toBe("2026-12-17T18:00:00.000Z");
    expect(row.ts_ist).toBe("2026-12-17T23:30:00.000+05:30");
    expect(row).toMatchObject({ run_id: "test-x", type: "note", item_id: "i1", attempt: 1, step: "s" });
    expect(row.detail.msg).toBe("[redacted] here");
    expect(readFileSync(join(out, "README.md"), "utf8")).toBe("test run\n");
  });

  it("maps run kinds to README lines", () => {
    expect(readmeLine("night-2026-12-17")).toBe("untouched qualifying run");
    expect(readmeLine("test-a")).toBe("test run");
    expect(readmeLine("chaos-a")).toBe("declared chaos run");
    expect(readmeLine("demo-a")).toBe("demo run");
    expect(readmeLine("other")).toBe("run");
  });

  it("leaves an unparseable timestamp as is", () => {
    expect(toIst("garbage")).toBe("garbage");
  });
});

describe("night export", () => {
  it("exports after a run and after a config error", async () => {
    const h = makeHarness();
    h.env.GITHUB_TOKEN = "ghp-long-token-1";
    h.env.SONAR_TOKEN = "sq-long-token-2";
    expect(await h.run(["--max-items", "0"])).toBe(0);
    const file = join(h.repoRoot, ".nightshift", "runs", "test-1", "events.jsonl");
    expect(readFileSync(file, "utf8")).toContain('"type":"process_exited"');

    const bad = join(h.root, "bad.json");
    writeFileSync(bad, "{}");
    const code = await runNight({
      argv: ["--config", bad, "--run-id", "test-bad"],
      env: h.env,
      repoRoot: h.repoRoot,
      listProcesses: async () => "",
      out: () => {},
    });
    expect(code).toBe(78);
    const badFile = join(h.repoRoot, ".nightshift", "runs", "test-bad", "events.jsonl");
    expect(existsSync(badFile)).toBe(true);
    expect(readFileSync(badFile, "utf8")).toContain('"type":"process_exited"');
  });
});

describe("shell scripts", () => {
  it.each(["scripts/install-units.sh", "scripts/commit-runs.sh"])("%s passes bash -n", (script) => {
    expect(() => execFileSync("/usr/bin/bash", ["-n", resolve(script)])).not.toThrow();
  });
});
