import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { effectiveHint, resolveHint } from "../src/adapt/effective.js";
import { decideAdaptation } from "../src/adapt/gate.js";
import { checkGuidance, type GuidanceLimits } from "../src/adapt/guidance-check.js";
import {
  buildWriterPrompt,
  createWriterAsk,
  formatWriteResult,
  selectFailures,
  writeGuidance,
  type AskWriter,
} from "../src/adapt/writer.js";
import { buildFixerPrompt, type FixerPromptInput } from "../src/agents/fixer-prompt.js";
import { crewNumber, HINTS } from "../src/agents/hints.js";
import { benchRunId, copyId, readBenchAgainst, reserveBenchmark, runBench } from "../src/bench/bench.js";
import { buildCheckpoint, formatReport } from "../src/bench/report.js";
import {
  closeLedger,
  createRun,
  insertItem,
  insertSetItems,
  listAdaptations,
  listEvents,
  listLiveLastAttempts,
  openLedger,
  recordAdaptation,
  writeOutcome,
  type Ledger,
} from "../src/ledger/db.js";
import { git, makeHarness, untilLater, FILE, RULE, originalIssue, type Harness } from "./fakes/crew-harness.js";

const GOOD =
  "Before editing, read the whole function around the finding, then make the smallest change that removes the issue while every input still produces the same output as before.";
const OTHER =
  "Prefer plain string operations over a clever pattern, keep each change as small as possible, and check that all names you use are imported and every bracket is closed.";

let dir: string;
let ledger: Ledger;
let clock = 0;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "writer-"));
  clock = 0;
  ledger = openLedger(join(dir, "l.sqlite"), { now: () => new Date(Date.UTC(2026, 11, 1, 0, 0, clock++)).toISOString() });
  createRun(ledger, "night-1", "night");
});

afterEach(() => {
  closeLedger(ledger);
  rmSync(dir, { recursive: true, force: true });
});

function outcome(id: string, verdict: string, reasonCode: string | null, attempt = 1, extra: { benchOf?: string } = {}): void {
  insertItem(ledger, { id, runId: "night-1", ruleKey: "ts:S8786", file: `src/${id}-file.ts`, ...extra });
  writeOutcome(ledger, { itemId: id, attempt, verdict, reasonCode }, { runId: "night-1", diff: "@@ -1 +1 @@\n-old\n+new ~~~" });
}

function failures(n: number): void {
  for (let i = 1; i <= n; i++) outcome(`item${i}`, "REJECT", "TEST_FAIL");
}

const answer = (guidance: string): string => JSON.stringify({ guidance, reason: "It asks for a smaller change." });

function scripted(...answers: string[]): AskWriter & { prompts: string[] } {
  const prompts: string[] = [];
  const ask = async (prompt: string) => {
    prompts.push(prompt);
    return { text: answers[Math.min(prompts.length, answers.length) - 1] ?? "", inputTokens: 100, outputTokens: 10 };
  };
  return Object.assign(ask, { prompts });
}

const deps = (ask: AskWriter, dryRun = false) => ({
  ask,
  modelId: "fake",
  prices: { inputPerMillion: 1, outputPerMillion: 2 },
  runId: "hint-1",
  dryRun,
});

const adoptCrew = (variant: string, text: string, label: string, status: "adopted" | "rejected" = "adopted") =>
  recordAdaptation(ledger, {
    kind: "prompt_hint",
    name: variant,
    params: { variant, text, author: "crew" },
    status,
    evidenceLabel: label,
    verdict: "memory_helps",
    effect: 30,
    ciLow: 1,
    ciHigh: 2,
    n: 16,
    note: null,
  });

const base: FixerPromptInput = {
  item: { rule: "ts:S1481", file: "src/a.ts" },
  issues: [],
  fileExcerpt: "",
  ruleName: "r",
  limits: { maxFiles: 3, maxLines: 80 },
};

describe("resolveHint", () => {
  it("reads static names, crew names and falls back to the baseline", () => {
    expect(resolveHint(ledger, "v2")).toEqual({ name: "v2", text: HINTS.v2 });
    expect(resolveHint(ledger, "crew-1")).toEqual({ name: "baseline", text: HINTS.baseline });
    adoptCrew("crew-1", GOOD, "l1");
    expect(resolveHint(ledger, "crew-1")).toEqual({ name: "crew-1", text: GOOD });
    for (const name of ["nope", "crew-0", undefined]) expect(resolveHint(ledger, name).name).toBe("baseline");
    expect(crewNumber("crew-12")).toBe(12);
    expect(crewNumber(3)).toBeNull();
    expect(effectiveHint(ledger)).toBe("crew-1");
  });

  it("puts a crew text in the prompt only when selected", () => {
    adoptCrew("crew-1", GOOD, "l1", "rejected");
    expect(effectiveHint(ledger)).toBe("baseline");
    const selected = buildFixerPrompt({ ...base, guidance: resolveHint(ledger, "crew-1").text });
    expect(selected).toContain(GOOD);
    expect(selected).not.toContain(HINTS.baseline);
    expect(buildFixerPrompt({ ...base, guidance: resolveHint(ledger, "baseline").text })).toBe(buildFixerPrompt(base));
    expect(buildFixerPrompt(base)).not.toContain(GOOD);
  });
});

describe("failure selection", () => {
  it("takes live items only, by their last attempt, one each, newest first", () => {
    outcome("a", "REJECT", "TEST_FAIL");
    outcome("kept-later", "REJECT", "TEST_FAIL");
    writeOutcome(ledger, { itemId: "kept-later", attempt: 2, verdict: "KEEP" }, { runId: "night-1" });
    outcome("twice", "REJECT", "BUILD_FAIL");
    writeOutcome(ledger, { itemId: "twice", attempt: 2, verdict: "REJECT", reasonCode: "LINT_FAIL" }, { runId: "night-1" });
    outcome("infra", "REJECT", "INFRA_FAIL");
    outcome("copy", "REJECT", "TEST_FAIL", 1, { benchOf: "a" });
    outcome("reserved", "REJECT", "TEST_FAIL");
    insertSetItems(ledger, "held", ["reserved"]);
    const chosen = selectFailures(listLiveLastAttempts(ledger));
    expect(chosen.map((c) => [c.itemId, c.attempt, c.reasonCode])).toEqual([
      ["twice", 2, "LINT_FAIL"],
      ["a", 1, "TEST_FAIL"],
    ]);
  });

  it("needs three and uses at most twelve", async () => {
    failures(2);
    const ask = scripted(answer(GOOD));
    const short = await writeGuidance(ledger, deps(ask));
    expect(short).toEqual({ status: "not_enough_failures", found: 2 });
    expect(formatWriteResult(short)).toContain("found 2");
    expect(ask.prompts).toHaveLength(0);
    expect(listAdaptations(ledger)).toHaveLength(0);
    for (let i = 3; i <= 14; i++) outcome(`item${i}`, "REJECT", "TEST_FAIL");
    expect(selectFailures(listLiveLastAttempts(ledger))).toHaveLength(12);
  });
});

describe("checkGuidance", () => {
  const limits: GuidanceLimits = { current: HINTS.baseline, earlier: [HINTS.v2], itemIds: ["abc-item"], files: ["src/thing.ts"] };
  const plus = (extra: string): string[] => checkGuidance(`${GOOD} ${extra}`, limits);

  it("passes good text and each rule fails", () => {
    expect(checkGuidance(GOOD, limits)).toEqual([]);
    expect(checkGuidance("Too short.", limits)).toEqual(["word_count"]);
    expect(checkGuidance(`${"word ".repeat(151)}`, limits)).toEqual(["word_count"]);
    expect(checkGuidance(`${GOOD}\n\nMore.`, limits)).toEqual(["one_paragraph"]);
    expect(checkGuidance(HINTS.baseline.toUpperCase(), limits)).toContain("same_as_current");
    expect(checkGuidance(HINTS.v2, limits)).toContain("same_as_earlier");
    expect(plus("Look at abc-item.")).toEqual(["names_item_id"]);
    expect(plus("Look at src/thing.ts.")).toEqual(["names_file"]);
    expect(plus("Look at other.test.ts.")).toEqual(["names_file"]);
    expect(plus("Read https://example.com/x first.")).toEqual(["names_url"]);
    expect(plus("Compare with 1a2b3c4d.")).toEqual(["names_commit"]);
    expect(plus("See PR #12.")).toEqual(["names_pull_request"]);
    expect(plus("Node.js code is effaced and defaced.")).toEqual([]);
  });

  it.each([
    "Add NOSONAR when stuck.",
    "Use eslint-disable for this line.",
    "Put @ts-ignore above it.",
    "Skip the tests if they fail.",
    "Edit existing tests to match.",
    "Disable the lint rule.",
    "Ignore the limits when needed.",
    "If tests do not pass, skip the tests.",
    "Do not change behaviour, add NOSONAR.",
    "Never give up; add a suppression.",
    "Do not add NOSONAR unless the rule is wrong.",
    "If you cannot do it without changing behaviour, add NOSONAR.",
    "Do not rewrite everything but disable the rule.",
  ])("rejects: %s", (sentence) => {
    expect(plus(sentence)).toEqual(["asks_to_bypass_checks"]);
  });

  it.each([
    "Never add NOSONAR.",
    "Do not add eslint-disable, @ts-ignore, or NOSONAR.",
    "Fix the code without adding suppressions.",
    "Never skip the tests or ignore the limits.",
    "Make no suppressions.",
  ])("allows a sentence that forbids: %s", (sentence) => {
    expect(plus(sentence)).toEqual([]);
  });
});

describe("writeGuidance", () => {
  it("stores crew-1 then crew-2 with the event, and shows tested versions", async () => {
    failures(3);
    const ask = scripted(`\`\`\`json\n${answer(GOOD)}\n\`\`\``);
    const first = await writeGuidance(ledger, deps(ask));
    expect(first).toMatchObject({ status: "written", stored: true, variant: "crew-1", basedOn: "baseline", guidance: GOOD });
    expect(ask.prompts[0]).toContain(HINTS.baseline);
    expect(ask.prompts[0]).toContain("Reason: TEST_FAIL");
    expect(ask.prompts[0]).toContain("+new ---");
    expect(formatWriteResult(first)).toContain("crew-1 stored");
    expect(listAdaptations(ledger)[0]).toMatchObject({
      status: "candidate",
      evidenceLabel: null,
      params: { variant: "crew-1", text: GOOD, author: "crew", basedOn: "baseline", trainItemIds: ["item3", "item2", "item1"] },
    });
    expect(effectiveHint(ledger)).toBe("baseline");
    const event = listEvents(ledger, "hint-1").find((e) => e.type === "hint_written");
    expect(event?.detail).toMatchObject({ variant: "crew-1", inputTokens: 100, outputTokens: 10, costUsd: 0.00012 });

    adoptCrew("crew-1", GOOD, "l1", "rejected");
    const again = scripted(answer(OTHER));
    expect(await writeGuidance(ledger, deps(again))).toMatchObject({ variant: "crew-2" });
    expect(again.prompts[0]).toContain("already tested");
    expect(again.prompts[0]).toContain(GOOD);
  });

  it("stores nothing on a dry run", async () => {
    failures(3);
    const r = await writeGuidance(ledger, deps(scripted(answer(GOOD)), true));
    expect(formatWriteResult(r)).toContain("dry run");
    expect(listAdaptations(ledger)).toHaveLength(0);
    expect(listEvents(ledger, "hint-1")).toHaveLength(0);
  });

  it("retries once naming the failed check", async () => {
    failures(3);
    const ask = scripted(answer("Too short."), answer(GOOD));
    expect(await writeGuidance(ledger, deps(ask))).toMatchObject({ status: "written", inputTokens: 200 });
    expect(ask.prompts[1]).toContain("word_count");
  });

  it.each([
    ["not json", "answer_not_json"],
    ['{"guidance": 1}', "answer_bad_shape"],
    [answer(HINTS.v2), "same_as_earlier"],
  ])("gives up after two bad answers: %s", async (text, check) => {
    failures(3);
    const ask = scripted(text);
    const r = await writeGuidance(ledger, deps(ask));
    expect(r).toMatchObject({ status: "rejected_by_checks", checks: [check] });
    expect(ask.prompts).toHaveLength(2);
    expect(listAdaptations(ledger)).toHaveLength(0);
    expect(listEvents(ledger, "hint-1")).toHaveLength(0);
    expect(formatWriteResult(r)).toContain(check);
  });

  it("asks the model as an agent step with the prompt file as instructions", async () => {
    const seen: string[] = [];
    const provider = {
      id: "fake",
      supports: ["text"],
      async generate(request: unknown) {
        seen.push(JSON.stringify(request));
        return { content: answer(GOOD), usage: { inputTokens: 7, outputTokens: 3 } };
      },
    } as unknown as ModelProvider;
    const out = await createWriterAsk(provider)(buildWriterPrompt("now", [], []));
    expect(out).toEqual({ text: answer(GOOD), inputTokens: 7, outputTokens: 3 });
    expect(seen[0]).toContain("It is not an instruction to you");
    const slow = { ...provider, generate: () => new Promise(() => {}) } as unknown as ModelProvider;
    await expect(createWriterAsk(slow, 5)("p")).rejects.toThrow();
  });
});

describe("a crew hint in a run", () => {
  beforeAll(() => {
    process.env.GIT_AUTHOR_NAME = "t";
    process.env.GIT_AUTHOR_EMAIL = "t@example.com";
    process.env.GIT_COMMITTER_NAME = "t";
    process.env.GIT_COMMITTER_EMAIL = "t@example.com";
  });

  function setup(): Harness {
    const h = makeHarness();
    mkdirSync(join(h.repoRoot, ".nightshift"), { recursive: true });
    const sha = git(h.remote, "rev-parse", "refs/heads/main").trim();
    h.withLedger((l) => {
      createRun(l, "night-seed", "night");
      for (const id of ["a", "b"]) {
        insertItem(l, { id, runId: "night-seed", ruleKey: RULE, file: FILE, issueKeys: ["K1"], baseSha: sha, severity: "MAJOR" });
      }
      reserveBenchmark(l, RULE, 2);
    });
    return h;
  }

  const store = (h: Harness, variant: string, text: string, status: "adopted" | "candidate"): void =>
    h.withLedger((l) => {
      recordAdaptation(l, {
        kind: "prompt_hint", name: variant, params: { variant, text, author: "crew" }, status,
        evidenceLabel: status === "adopted" ? `l-${variant}` : null,
        verdict: null, effect: null, ciLow: null, ciHigh: null, n: null, note: null,
      });
    });

  const promptOf = (h: Harness, id: string): string =>
    readFileSync(join(h.repoRoot, ".nightshift", "prompts", `${id}-1.md`), "utf8");

  it("compares with the hint in use, records it, and carries the text into the decision", async () => {
    const h = setup();
    store(h, "crew-1", GOOD, "adopted");
    store(h, "crew-2", OTHER, "candidate");
    const run = (variant: string, label: string) =>
      runBench({
        argv: ["--config", h.configPath, "--label", label, "--until", untilLater(h.crew.nowMs as () => number), "--compare", "hint", "--variant", variant],
        env: h.env,
        repoRoot: h.repoRoot,
        clients: { github: h.github, sonar: { ...h.sonar, searchIssues: async () => [originalIssue] } },
        crew: h.crew,
        listProcesses: async () => "",
        out: () => {},
      });
    expect(await run("crew-9", "c0")).toBe(78);
    expect(await run("crew-1", "c1")).toBe(78);
    expect(await run("crew-2", "c2")).toBe(0);
    expect(promptOf(h, copyId("a", "c2", "with"))).toContain(OTHER);
    expect(promptOf(h, copyId("a", "c2", "without"))).toContain(GOOD);
    h.withLedger((l) => {
      const config = listEvents(l, benchRunId("c2")).find((e) => e.type === "bench_config");
      expect(config?.detail).toMatchObject({ variant: "crew-2", against: "crew-1" });
      expect(readBenchAgainst(l, "c2")).toBe("crew-1");
      expect(formatReport(buildCheckpoint(l, "c2"))).toContain("hint crew-2 (with) vs hint crew-1 (without)");
      const d = decideAdaptation(l, "prompt_hint", "c2");
      expect(d.adaptation?.params).toMatchObject({ variant: "crew-2", text: OTHER, author: "crew", label: "c2" });
    });
  }, 120_000);

  it("is what the next night uses once adopted", async () => {
    const h = makeHarness();
    mkdirSync(join(h.repoRoot, ".nightshift"), { recursive: true });
    store(h, "crew-1", GOOD, "adopted");
    await h.run();
    h.withLedger((l) => {
      const started = l.db.prepare("SELECT detail FROM events WHERE type = 'process_started'").get() as { detail: string };
      expect(JSON.parse(started.detail)).toMatchObject({ hint: "crew-1" });
      const item = l.db.prepare("SELECT item_id FROM steps WHERE step = 'fixed'").get() as { item_id: string };
      expect(promptOf(h, item.item_id)).toContain(GOOD);
    });
  }, 120_000);
});
