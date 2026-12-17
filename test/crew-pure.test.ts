import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  asNumber,
  asRecord,
  asString,
  asStringArray,
  buildPrBody,
  countTargetIssues,
  cut,
  isInScope,
  numberedExcerpt,
  outOfScopeFiles,
  parseTirionPids,
} from "../src/crew/pure.js";
import { checkEnv, runShell, tail } from "../src/crew/shell.js";
import {
  claimItem,
  closedItemIds,
  closeLedger,
  createRun,
  getItem,
  incrementRunsUsed,
  insertItem,
  listItemIds,
  nextItem,
  openLedger,
  setItemStatus,
} from "../src/ledger/db.js";
import { defaultRunId, runKindOf, startupRepair, stepNumber } from "../src/night.js";
import { startStep, listEvents } from "../src/ledger/db.js";

describe("pure helpers", () => {
  it("numbers an excerpt around the issue lines", () => {
    const content = Array.from({ length: 50 }, (_, i) => `l${i + 1}`).join("\n");
    const out = numberedExcerpt(content, [20, null]).split("\n");
    expect(out[0]).toBe(" 5  l5");
    expect(out.at(-1)).toBe("35  l35");
    expect(numberedExcerpt(content, [null]).split("\n")).toHaveLength(31);
    expect(numberedExcerpt("", [1])).toBe("");
    expect(numberedExcerpt("a\n", [1])).toBe("1  a");
  });

  it("decides scope", () => {
    expect(isInScope("src/a.js", "src/a.js")).toBe(true);
    expect(isInScope("src/a.test.js", "src/a.js")).toBe(true);
    expect(isInScope("src/sub/a.test.js", "src/a.js")).toBe(false);
    expect(outOfScopeFiles(["src/a.js", "src/b.js"], "src/a.js")).toEqual(["src/b.js"]);
  });

  it("counts target issues within 3 lines", () => {
    const base = { key: "k", severity: "", type: "", component: "", message: "" };
    const orig = [{ rule: "r", file: "f", line: 10 }];
    const mk = (line: number | null, rule = "r", file = "f") => ({ ...base, rule, file, line });
    expect(countTargetIssues(orig, [mk(13), mk(14), mk(7), mk(10, "x"), mk(10, "r", "g"), mk(null)])).toBe(2);
    expect(countTargetIssues([{ rule: "r", file: "f", line: null }], [mk(1)])).toBe(0);
  });

  it("builds the PR body", () => {
    const body = buildPrBody({
      rule: "r",
      file: "f",
      issues: [{ line: 3, message: "m" }, { line: null, message: "n" }],
      summary: "x".repeat(300),
    });
    expect(body).toContain("- line 3: m");
    expect(body).toContain("- line unknown: n");
    expect(body).toContain(`Fixer summary: ${"x".repeat(200)}\n`);
    expect(body).toContain("Opened by Debt Crew. Kept only if build, tests, lint and SonarQube pass.");
    expect(cut("abc", 5)).toBe("abc");
  });

  it("reads json fields defensively", () => {
    expect(asRecord([1])).toEqual({});
    expect(asRecord(null)).toEqual({});
    expect(asString(1)).toBeNull();
    expect(asNumber("1")).toBeNull();
    expect(asStringArray(["a", 1])).toEqual(["a"]);
    expect(asStringArray(undefined)).toEqual([]);
  });

  it("finds tirion processes by worktree path", () => {
    const ps = [
      "  PID COMMAND",
      " 11 /usr/local/bin/tirion --cd /w/worktrees/abc --access workspace",
      " 12 /usr/local/bin/tirion --cd /other/worktrees/abc",
      " 13 node /w/worktrees/abc/run.js",
    ].join("\n");
    expect(parseTirionPids(ps, "/w")).toEqual([11]);
  });
});

describe("shell helpers", () => {
  it("runs commands and keeps output tails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dc-sh-"));
    const ok = await runShell("echo hi; echo err >&2", dir, checkEnv());
    expect(ok.exitCode).toBe(0);
    expect(ok.output).toContain("hi");
    expect((await runShell("exit 3", dir, checkEnv())).exitCode).toBe(3);
    expect((await runShell("sleep 5", dir, checkEnv(), 50)).exitCode).not.toBe(0);
    expect(tail("abcdef", 3)).toBe("def");
    expect(tail("ab", 3)).toBe("ab");
    const env = checkEnv("/opt/node/bin/node");
    expect(env).toEqual({ PATH: "/opt/node/bin:/usr/bin:/bin", HOME: "/tmp" });
  });
});

describe("ledger item helpers", () => {
  it("queues, claims and closes items", () => {
    const dir = mkdtempSync(join(tmpdir(), "dc-led-"));
    const ledger = openLedger(join(dir, "l.sqlite"));
    createRun(ledger, "r1", "test");
    insertItem(ledger, { id: "a", runId: "r1", ruleKey: "x", file: "f", issueKeys: ["k"], baseSha: "s" });
    insertItem(ledger, { id: "b", runId: "r1", ruleKey: "x", file: "g" });
    expect(listItemIds(ledger)).toEqual(["a", "b"]);
    expect(getItem(ledger, "a")).toMatchObject({ status: "queued", issueKeys: ["k"], baseSha: "s" });
    expect(getItem(ledger, "zz")).toBeUndefined();
    expect(nextItem(ledger)?.id).toBe("a");
    expect(claimItem(ledger, "b")).toBe(true);
    expect(claimItem(ledger, "b")).toBe(false);
    expect(nextItem(ledger)?.id).toBe("b");
    setItemStatus(ledger, "b", "kept");
    setItemStatus(ledger, "a", "rejected");
    expect(nextItem(ledger)).toBeUndefined();
    expect(closedItemIds(ledger, "r1")).toEqual(["a", "b"]);
    expect(incrementRunsUsed(ledger, "r1")).toBe(1);
    expect(incrementRunsUsed(ledger, "r1")).toBe(2);
    closeLedger(ledger);
  });
});

describe("night helpers", () => {
  it("derives run kinds, ids and step numbers", () => {
    expect(runKindOf("chaos-1")).toBe("chaos");
    expect(runKindOf("test-1")).toBe("test");
    expect(runKindOf("demo-1")).toBe("demo");
    expect(runKindOf("night-1")).toBe("night");
    expect(defaultRunId(new Date("2026-12-17T10:00:00Z"))).toBe("night-2026-12-17");
    expect(stepNumber("fixed")).toBe(3);
    expect(stepNumber("closeout")).toBeNull();
  });

  it("repairs on start-up: interrupts, kills, writes resume events", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dc-rep-"));
    mkdirSync(join(dir, "x"));
    writeFileSync(join(dir, "x", "f"), "");
    const ledger = openLedger(join(dir, "l.sqlite"));
    startStep(ledger, { itemId: "a", attempt: 1, step: "pushed" });
    startStep(ledger, { itemId: "a", attempt: 0, step: "closeout" });
    const killed: number[] = [];
    await startupRepair(
      ledger,
      "night-1",
      "night",
      "/w",
      async () => "5 tirion --cd /w/worktrees/a\n6 bash",
      (pid) => killed.push(pid),
    );
    expect(killed).toEqual([5]);
    const events = listEvents(ledger, "night-1");
    expect(events).toHaveLength(1);
    expect(events[0]?.detail).toBe("picked up again at step 5 of 8");
    closeLedger(ledger);
  });
});
