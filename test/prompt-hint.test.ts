import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { effectiveHint } from "../src/adapt/effective.js";
import { decideAdaptation, formatDecision, hintRule } from "../src/adapt/gate.js";
import { proposeHint } from "../src/adapt/propose.js";
import { buildFixerPrompt, type FixerPromptInput } from "../src/agents/fixer-prompt.js";
import { HINTS, hintText, isHintName } from "../src/agents/hints.js";
import { runTirion } from "../src/agents/tirion-runner.js";
import { benchRunId, copyId, readBenchHint, readBenchKind, reserveBenchmark, runBench } from "../src/bench/bench.js";
import { formatReport, buildCheckpoint } from "../src/bench/report.js";
import type { SonarApi } from "../src/crew/env.js";
import { adaptPage } from "../src/dashboard/adapt-page.js";
import { adaptationHeadline } from "../src/adapt/format.js";
import {
  closeLedger,
  createRun,
  insertItem,
  insertSetItems,
  listAdaptations,
  listEvents,
  openLedger,
  recordAdaptation,
  writeOutcome,
  type Ledger,
} from "../src/ledger/db.js";
import { git, makeHarness, untilLater, FILE, RULE, originalIssue, type Harness } from "./fakes/crew-harness.js";

const base: FixerPromptInput = {
  item: { rule: "ts:S1481", file: "src/a.ts" },
  issues: [{ key: "k1", rule: "ts:S1481", severity: "MAJOR", type: "CODE_SMELL", component: "p:src/a.ts", file: "src/a.ts", line: 12, message: "Remove unused x" }],
  fileExcerpt: "12 | const x = 1;",
  ruleName: "Unused locals",
  limits: { maxFiles: 3, maxLines: 80 },
};

const TODAYS_PROMPT = `# Fix SonarQube rule ts:S1481: Unused locals

File: \`src/a.ts\`

## Issues

- line 12: Remove unused x

## File excerpt

\`\`\`
12 | const x = 1;
\`\`\`

## Limits

- Change only \`src/a.ts\` and \`*.test.*\` files next to it.
- Change at most 3 files and 80 changed lines.
- Do not run commands.
- Do not commit.
- Never add or widen \`eslint-disable\`, \`@ts-ignore\`, \`NOSONAR\` or similar suppressions; fix the code.
- Change nothing only if every rewrite would change behaviour, and then say which behaviour.

## Task

The SonarQube finding is the target. Change the code so SonarQube no longer reports this issue, while keeping behaviour the same. Do not argue that the finding is a false positive.
For regex findings such as S8786, a fix usually means removing the ambiguity: anchor the pattern, use a possessive-style rewrite with lookahead, bound the repetition, or split into simple string checks.
`;

describe("hints", () => {
  it("keeps the baseline prompt byte-identical", () => {
    expect(buildFixerPrompt(base)).toBe(TODAYS_PROMPT);
    expect(buildFixerPrompt({ ...base, hint: "baseline" })).toBe(TODAYS_PROMPT);
    expect(buildFixerPrompt({ ...base, hint: "nonsense" })).toBe(TODAYS_PROMPT);
  });

  it("shows v2 only when selected, in under 80 words", () => {
    const p = buildFixerPrompt({ ...base, hint: "v2" });
    expect(p).toContain(HINTS.v2);
    expect(p).not.toContain("possessive-style");
    expect(buildFixerPrompt(base)).not.toContain(HINTS.v2);
    expect(HINTS.v2.split(/\s+/).length).toBeLessThan(80);
    for (const s of ["(?=(…))\\1", "still flags", "mutually exclusive", "{0,N}", "plain string operations", "same matched language", "closes with `/`", "balanced"]) {
      expect(HINTS.v2).toContain(s);
    }
  });

  it("knows its names", () => {
    expect(isHintName("v2")).toBe(true);
    expect(isHintName("toString")).toBe(false);
    expect(hintText(undefined)).toBe(HINTS.baseline);
  });
});

let dir: string;
let ledger: Ledger;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hint-"));
  ledger = openLedger(join(dir, "l.sqlite"), { now: () => "2026-12-01T10:00:00.000Z" });
});

afterEach(() => {
  closeLedger(ledger);
  rmSync(dir, { recursive: true, force: true });
});

function hintRun(label: string, keptWith: boolean[], keptWithout: boolean[]): void {
  createRun(ledger, benchRunId(label), "test");
  ledger.db
    .prepare("INSERT INTO events (ts_utc, run_id, type, detail) VALUES ('', ?, 'bench_config', ?)")
    .run(benchRunId(label), JSON.stringify({ kind: "prompt_hint", variant: "v2", set: "main", lessons: "off" }));
  insertSetItems(ledger, "main", keptWith.map((_, i) => `${label}-i${i}`));
  keptWith.forEach((kept, i) => {
    const id = `${label}-i${i}`;
    for (const [arm, k] of [["with", kept], ["without", keptWithout[i] ?? false]] as const) {
      const copy = copyId(id, label, arm);
      insertItem(ledger, { id: copy, runId: benchRunId(label), ruleKey: RULE, file: FILE, benchOf: id, benchLabel: label, benchArm: arm });
      writeOutcome(ledger, { itemId: copy, attempt: 1, verdict: k ? "KEEP" : "REJECT" });
    }
  });
}

describe("hint gate", () => {
  const wins = Array.from({ length: 16 }, () => true);
  const losses = Array.from({ length: 16 }, () => false);

  it("adopts v2 when the with arm wins, and is idempotent", () => {
    hintRun("h1", wins, losses);
    const d = decideAdaptation(ledger, "prompt_hint", "h1");
    expect(d).toMatchObject({ status: "adopted", repeated: false, note: "memory_helps" });
    expect(d.adaptation).toMatchObject({ kind: "prompt_hint", params: { variant: "v2", label: "h1" }, verdict: "memory_helps", n: 16 });
    expect(d.adaptation?.effect).not.toBeNull();
    expect(d.adaptation?.ciLow).not.toBeNull();
    expect(decideAdaptation(ledger, "prompt_hint", "h1")).toMatchObject({ status: "adopted", repeated: true });
    expect(listAdaptations(ledger)).toHaveLength(1);
    expect(formatDecision("prompt_hint", "h1", d)).toContain("verdict memory_helps");
    expect(effectiveHint(ledger)).toBe("v2");
  });

  it("rejects on a harm signal", () => {
    hintRun("h2", losses, wins);
    expect(decideAdaptation(ledger, "prompt_hint", "h2")).toMatchObject({ status: "rejected" });
    expect(effectiveHint(ledger)).toBe("baseline");
  });

  it("keeps anything else as a candidate", () => {
    hintRun("h3", [true, false], [false, true]);
    expect(decideAdaptation(ledger, "prompt_hint", "h3").status).toBe("candidate");
    expect(hintRule("not_testable").status).toBe("candidate");
    expect(effectiveHint(ledger)).toBe("baseline");
  });

  it("records nothing for a label that is not a hint run", () => {
    const d = decideAdaptation(ledger, "prompt_hint", "nope");
    expect(d.adaptation).toBeNull();
    expect(listAdaptations(ledger)).toHaveLength(0);
  });
});

describe("night hint", () => {
  const adopt = (variant: unknown, label: string, status: "adopted" | "candidate" = "adopted") =>
    recordAdaptation(ledger, {
      kind: "prompt_hint", name: "h", params: { variant } as never, status, evidenceLabel: label,
      verdict: null, effect: null, ciLow: null, ciHigh: null, n: null, note: null,
    });

  it("is the baseline without an adopted hint", () => {
    expect(effectiveHint(ledger)).toBe("baseline");
    adopt("v2", "c1", "candidate");
    expect(effectiveHint(ledger)).toBe("baseline");
  });

  it("is the latest adopted hint, and ignores unknown names", () => {
    adopt("v2", "a1");
    expect(effectiveHint(ledger)).toBe("v2");
    adopt("baseline", "a2");
    expect(effectiveHint(ledger)).toBe("baseline");
    adopt("bogus", "a3");
    expect(effectiveHint(ledger)).toBe("baseline");
  });
});

describe("adapt:propose", () => {
  it("creates one candidate and the page shows it as waiting for evidence", () => {
    const first = proposeHint(ledger, "v2");
    expect(first.created).toBe(true);
    expect(first.adaptation).toMatchObject({ kind: "prompt_hint", status: "candidate", params: { variant: "v2" }, evidenceLabel: null });
    expect(first.adaptation.note).toContain("still flags");
    expect(first.adaptation.note).toContain("Unterminated regexp literal");
    expect(proposeHint(ledger, "v2")).toMatchObject({ created: false });
    expect(listAdaptations(ledger)).toHaveLength(1);
    const rows = listAdaptations(ledger);
    expect(adaptationHeadline(rows)).toContain("1 waiting for evidence");
    const page = adaptPage(rows).body;
    expect(String(page)).toContain("prompt hint");
    expect(String(page)).toContain("candidate");
    expect(effectiveHint(ledger)).toBe("baseline");
  });

  it("refuses the baseline and unknown names", () => {
    expect(() => proposeHint(ledger, "baseline")).toThrow();
    expect(() => proposeHint(ledger, "v9")).toThrow();
  });
});

describe("bench --compare hint", () => {
  beforeAll(() => {
    process.env.GIT_AUTHOR_NAME = "t";
    process.env.GIT_AUTHOR_EMAIL = "t@example.com";
    process.env.GIT_COMMITTER_NAME = "t";
    process.env.GIT_COMMITTER_EMAIL = "t@example.com";
  });

  const realisticTirion: typeof runTirion = async (opts) => {
    const run = await runTirion(opts);
    return run.result ? { ...run, result: { ...run.result, usage: { total_tokens: 5000 } } } : run;
  };

  function benchSonar(h: Harness): SonarApi {
    return {
      ...h.sonar,
      async searchIssues() {
        return [originalIssue];
      },
      async pullRequestAnalysis(_key, number) {
        const pr = h.prs.find((p) => p.number === number);
        const sha = pr ? h.remoteBranchSha(pr.head) : null;
        return sha === null ? null : { commitSha: sha, analysisDate: "", gateStatus: "OK" };
      },
    };
  }

  function run(h: Harness, label: string, extra: string[]) {
    return runBench({
      argv: ["--config", h.configPath, "--label", label, "--until", untilLater(h.crew.nowMs as () => number), ...extra],
      env: h.env,
      repoRoot: h.repoRoot,
      clients: { github: h.github, sonar: benchSonar(h) },
      crew: { ...h.crew, runTirion: realisticTirion },
      listProcesses: async () => "",
      out: () => {},
    });
  }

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

  const promptOf = (h: Harness, id: string, label: string, arm: "with" | "without"): string =>
    readFileSync(join(h.repoRoot, ".nightshift", "prompts", `${copyId(id, label, arm)}-1.md`), "utf8");

  it("gives the arms their hints, the same lessons, and records the config", async () => {
    const h = setup();
    expect(await run(h, "hint1", ["--compare", "hint", "--variant", "v2"])).toBe(0);
    h.withLedger((l) => {
      const cfg = listEvents(l, benchRunId("hint1")).find((e) => e.type === "bench_config");
      expect(cfg?.detail).toMatchObject({ kind: "prompt_hint", variant: "v2", lessons: "off" });
      expect(readBenchKind(l, "hint1")).toBe("prompt_hint");
      expect(readBenchHint(l, "hint1")).toBe("v2");
      const report = formatReport(buildCheckpoint(l, "hint1"));
      expect(report).toContain("hint v2");
      expect(report).toContain("baseline");
      expect(report).not.toContain("with memory");
      for (const id of ["a", "b"]) {
        expect(l.db.prepare("SELECT status FROM items WHERE id = ?").get(copyId(id, "hint1", "with"))).toEqual({ status: "kept" });
      }
    });
    for (const id of ["a", "b"]) {
      const withArm = promptOf(h, id, "hint1", "with");
      const withoutArm = promptOf(h, id, "hint1", "without");
      expect(withArm).toContain(HINTS.v2);
      expect(withArm).not.toContain(HINTS.baseline);
      expect(withoutArm).toContain(HINTS.baseline);
      expect(withoutArm).not.toContain(HINTS.v2);
      expect(withArm.replace(HINTS.v2, "")).toBe(withoutArm.replace(HINTS.baseline, ""));
    }
  }, 120_000);

  it("refuses to mix modes on a label and rejects bad flags", async () => {
    const h = setup();
    expect(await run(h, "bad1", ["--compare", "other"])).toBe(78);
    expect(await run(h, "bad2", ["--compare", "hint"])).toBe(78);
    expect(await run(h, "bad3", ["--compare", "hint", "--variant", "baseline"])).toBe(78);
    expect(await run(h, "bad4", ["--variant", "v2"])).toBe(78);
    h.withLedger((l) => {
      createRun(l, benchRunId("mix1"), "test");
      l.db.prepare("INSERT INTO events (ts_utc, run_id, type, detail) VALUES ('', ?, 'bench_config', ?)").run(benchRunId("mix1"), '{"set":"main"}');
      createRun(l, benchRunId("mix2"), "test");
      l.db.prepare("INSERT INTO events (ts_utc, run_id, type, detail) VALUES ('', ?, 'bench_config', ?)").run(benchRunId("mix2"), '{"kind":"prompt_hint","variant":"v2","set":"main"}');
    });
    expect(await run(h, "mix1", ["--compare", "hint", "--variant", "v2"])).toBe(78);
    expect(await run(h, "mix2", [])).toBe(78);
  }, 120_000);
});
