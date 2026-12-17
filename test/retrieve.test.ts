import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildFixerPrompt, similarLabel, type FixerPromptInput } from "../src/agents/fixer-prompt.js";
import type { StepContext } from "../src/crew/attempt.js";
import { closeLedger, listEvents, openLedger, type Ledger, type MemoryOutcome } from "../src/ledger/db.js";
import { buildMemoryIndex, changedLines, messagesOf, parseOutcomeId, retrieveExamples, trustOf } from "../src/memory/retrieve.js";
import { runMemoryStep } from "../src/memory/stored.js";
import { splitIdentifiers } from "../src/memory/tokens.js";

function row(over: Partial<MemoryOutcome>): MemoryOutcome {
  return {
    itemId: "a", attempt: 1, verdict: "KEEP", reasonCode: null, humanDecision: null, runId: "night-1",
    ruleKey: "ts:S1481", file: "src/a.ts", linesChanged: 1, diff: "-const unusedValue = 1;\n+// removed",
    context: "const unusedValue = 1;", issueMessages: JSON.stringify(["Remove unused unusedValue"]),
    prNumber: null, createdUtc: null, decidedUtc: null, detailError: null, ...over,
  };
}
const query = {
  itemId: "q", ruleKey: "ts:S1481", issueMessages: ["Remove unused unusedValue"], file: "src/q.ts",
  context: "const unusedValue = 2;",
};
const filler = (n: number): MemoryOutcome[] =>
  Array.from({ length: n }, (_, i) =>
    row({ itemId: `f${i}`, ruleKey: "ts:S9", file: `src/f${i}.ts`, diff: `+alpha${i} beta${i}`, context: `gamma${i}`, issueMessages: JSON.stringify([`delta${i}`]) }));

describe("splitIdentifiers", () => {
  it("splits cases and separators", () => {
    expect(splitIdentifiers("parseHTMLTag")).toBe("parse HTML Tag");
    expect(splitIdentifiers("XMLHttpRequest")).toBe("XML Http Request");
    expect(splitIdentifiers("a_b-c.d/e")).toBe("a b c d e");
    expect(splitIdentifiers("")).toBe("");
  });
  it("handles long input", () => {
    const long = "aB".repeat(100000);
    expect(splitIdentifiers(long).length).toBe(long.length + 100000);
  });
});

describe("helpers", () => {
  it("parses ids, messages and diff lines", () => {
    expect(parseOutcomeId("x:y:2")).toEqual({ itemId: "x:y", attempt: 2 });
    expect(parseOutcomeId("nope")).toBeNull();
    expect(messagesOf(null)).toEqual([]);
    expect(messagesOf('["a",1]')).toEqual(["a"]);
    expect(messagesOf("plain")).toEqual(["plain"]);
    expect(messagesOf("5")).toEqual(["5"]);
    expect(changedLines("--- a\n+++ b\n+x\n-y\n z")).toEqual(["+x", "-y"]);
  });
  it("derives trust", () => {
    expect(trustOf(row({ humanDecision: "merged" }))).toBe("merged");
    expect(trustOf(row({ humanDecision: "closed" }))).toBe("closed");
    expect(trustOf(row({}))).toBe("kept");
    expect(trustOf(row({ verdict: "REJECT" }))).toBe("failed");
  });
});

describe("retrieveExamples", () => {
  it("snapshot is stable and order independent", () => {
    const rows = [row({ itemId: "a" }), row({ itemId: "b" })];
    expect(buildMemoryIndex(rows).snapshot).toBe(buildMemoryIndex([...rows].reverse()).snapshot);
    expect(buildMemoryIndex(rows).snapshot).toMatch(/^[0-9a-f]{12}$/);
  });
  it("never returns the item's own rows; same rule first", () => {
    const rows = [
      ...filler(6),
      row({ itemId: "q", attempt: 1 }),
      row({ itemId: "other", ruleKey: "ts:S2", diff: "-const unusedValue = 1;\n+x", context: "const unusedValue = 1;" }),
      row({ itemId: "same", ruleKey: "ts:S1481", diff: "-unusedValue", context: "" }),
    ];
    const got = retrieveExamples(buildMemoryIndex(rows), query);
    expect(got.map((g) => g.id)).not.toContain("q:1");
    expect(got[0]!.id).toBe("same:1");
    expect(got.map((g) => g.id)).toContain("other:1");
    expect(got[0]!.ratio).toBeGreaterThan(0.3);
  });
  it("drops weak hits and returns none for no overlap", () => {
    expect(retrieveExamples(buildMemoryIndex(filler(5)), { ...query, ruleKey: "zz", issueMessages: ["qqq"], file: "q", context: "www" })).toEqual([]);
    expect(retrieveExamples(buildMemoryIndex([]), query)).toEqual([]);
    expect(retrieveExamples(buildMemoryIndex([row({ itemId: "q" })]), query)).toEqual([]);
  });
  it("limits failed to one and total to three", () => {
    const rows = [
      ...filler(6),
      row({ itemId: "f1x", verdict: "REJECT" }),
      row({ itemId: "f2x", humanDecision: "closed" }),
      row({ itemId: "k1" }), row({ itemId: "k2" }), row({ itemId: "k3", humanDecision: "merged" }),
    ];
    const got = retrieveExamples(buildMemoryIndex(rows), query);
    expect(got).toHaveLength(3);
    expect(got.filter((g) => g.trust === "failed" || g.trust === "closed").length).toBeLessThanOrEqual(1);
    const failedOnly = retrieveExamples(buildMemoryIndex([...filler(6), row({ itemId: "x", verdict: "REJECT" }), row({ itemId: "y", humanDecision: "closed" })]), query);
    expect(failedOnly).toHaveLength(1);
  });
});

describe("prompt section", () => {
  const base: FixerPromptInput = {
    item: { rule: "r", file: "f.ts" }, issues: [], fileExcerpt: "x", ruleName: "n", limits: { maxFiles: 1, maxLines: 1 },
  };
  const ex = (trust: "merged" | "kept" | "failed" | "closed", diff = "+a") => ({ rule: "r1", file: "g.ts", trust, reasonCode: "TEST_FAIL", diff });
  it("shows labels", () => {
    const p = buildFixerPrompt({ ...base, similar: [ex("merged"), ex("kept"), ex("failed"), ex("closed")] });
    for (const s of ["## Similar past fixes", "Merged by a person.", "Kept: passed tests and SonarQube, not yet reviewed by a person.",
      "Failed: Tests failed after the change.", "Closed by a person without merging.", "```diff"]) expect(p).toContain(s);
    expect(similarLabel({ trust: "failed", reasonCode: null })).toBe("Failed: The reason was not recorded.");
  });
  it("caps diff sizes", () => {
    const p = buildFixerPrompt({ ...base, similar: [ex("kept", "K".repeat(3000)), ex("failed", "F".repeat(3000))] });
    expect(p).toContain("K".repeat(1700));
    expect(p).not.toContain("K".repeat(1701));
    expect(p).toContain("F".repeat(1200));
    expect(p).not.toContain("F".repeat(1201));
  });
  it("omits the section without memory or examples", () => {
    expect(buildFixerPrompt({ ...base, similar: [ex("kept")], withMemory: false })).not.toContain("Similar past fixes");
    expect(buildFixerPrompt({ ...base, similar: [] })).not.toContain("Similar past fixes");
  });
});

describe("runMemoryStep", () => {
  let dir: string;
  let ledger: Ledger;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "mem-"));
    ledger = openLedger(join(dir, "l.db"));
  });
  afterEach(() => {
    closeLedger(ledger);
    rmSync(dir, { recursive: true, force: true });
  });
  const input = (memoryIndex = buildMemoryIndex([...filler(6), row({ itemId: "same" })])) => ({
    memoryIndex, withMemory: true, ruleKey: query.ruleKey, file: query.file,
    issueMessages: query.issueMessages, context: query.context,
  });
  const ctx = (): StepContext => ({ ledger, itemId: "q", attempt: 1, runId: "r1", prior: () => null });

  it("replays the stored result and writes one event", async () => {
    const first = await runMemoryStep(ctx(), input());
    expect(first.examples.map((e) => e.id)).toEqual(["same:1"]);
    const second = await runMemoryStep(ctx(), input(buildMemoryIndex([])));
    expect(second).toEqual(first);
    expect(listEvents(ledger, "r1").filter((e) => e.type === "memory_retrieved")).toHaveLength(1);
  });
  it("returns no examples when memory is off or missing", async () => {
    const off = await runMemoryStep({ ...ctx(), itemId: "z" }, { ...input(), withMemory: false });
    expect(off.examples).toEqual([]);
    const none = await runMemoryStep({ ...ctx(), itemId: "y" }, { ...input(), memoryIndex: undefined });
    expect(none).toEqual({ snapshot: "", examples: [], withMemory: true });
  });
});
