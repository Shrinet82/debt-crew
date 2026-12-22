import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { AgentWorkflowRunner, agentStep, defineWorkflow, OmegaRuntime, ProviderRegistry } from "@future-agi/omega-core";
import type { ModelProvider, ModelRequest, ModelResponse } from "@future-agi/omega-core";
import { z } from "zod";
import { costUsd, stripFence, type Prices } from "../agents/dispatcher.js";
import { changedLines } from "../agents/fixer-prompt.js";
import { crewNumber, HINTS } from "../agents/hints.js";
import { REPAIRABLE_REASONS } from "../crew/repair.js";
import {
  listAdaptations,
  listLiveLastAttempts,
  listSteps,
  recordAdaptation,
  recordEvent,
  type Ledger,
  type LiveLastAttempt,
} from "../ledger/db.js";
import { failureEvidence } from "../memory/evidence.js";
import { effectiveHint, paramsOf, resolveHint } from "./effective.js";
import { HINT_NAME_PREFIX } from "./gate.js";
import { checkGuidance } from "./guidance-check.js";

export const MIN_FAILURES = 3;
export const MAX_FAILURES = 12;
export const WRITER_DIFF_CHARS = 1200;
export const WRITER_TIMEOUT_MS = 60_000;

export interface WriterAnswer {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

export type AskWriter = (prompt: string) => Promise<WriterAnswer>;

/** Builds the writer's model call, run as an Omega agent step on the given provider. */
export function createWriterAsk(inner: ModelProvider, timeoutMs: number = WRITER_TIMEOUT_MS): AskWriter {
  const instructions = readFileSync(new URL("../../prompts/prompt-writer.md", import.meta.url), "utf8");
  return async (prompt) => {
    const tally: WriterAnswer = { text: "", inputTokens: 0, outputTokens: 0 };
    const provider = {
      id: inner.id,
      supports: inner.supports,
      honorsMaxOutputTokens: inner.honorsMaxOutputTokens,
      async generate(request: ModelRequest): Promise<ModelResponse> {
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("model call timed out")), timeoutMs);
        });
        try {
          const response = await Promise.race([inner.generate(request), timeout]);
          tally.text = typeof response.content === "string" ? response.content : JSON.stringify(response.content);
          tally.inputTokens += response.usage?.inputTokens ?? 0;
          tally.outputTokens += response.usage?.outputTokens ?? 0;
          return response;
        } finally {
          clearTimeout(timer);
        }
      },
    } as ModelProvider;
    const workflow = defineWorkflow({
      name: "prompt-writer",
      steps: [
        agentStep("write", { id: "prompt-writer", name: "prompt-writer", instructions, model: provider.id }, { inline: true }),
      ],
    });
    const runtime = new OmegaRuntime({ providers: new ProviderRegistry().register(provider) });
    const runner = new AgentWorkflowRunner({ runtime, journal: false });
    const out = await runner.run(workflow.workflow, { input: prompt });
    if (out.status !== "succeeded") throw new Error(`prompt-writer workflow ${out.status}`);
    return tally;
  };
}

/** The failures to learn from: rejected for a repairable reason, at most `MAX_FAILURES`, in the given order. */
export function selectFailures(rows: readonly LiveLastAttempt[]): LiveLastAttempt[] {
  return rows
    .filter((r) => r.verdict === "REJECT" && r.reasonCode !== null && REPAIRABLE_REASONS.includes(r.reasonCode))
    .slice(0, MAX_FAILURES);
}

export interface TestedVersion {
  name: string;
  text: string;
  status: string;
  verdict: string | null;
  effect: number | null;
  n: number | null;
}

/** Crew versions that have a test result, oldest first. */
export function testedVersions(ledger: Ledger): TestedVersion[] {
  return listAdaptations(ledger)
    .filter((a) => a.kind === "prompt_hint" && a.evidenceLabel !== null && crewNumber(paramsOf(a).variant) !== null)
    .reverse()
    .map((a) => {
      const name = paramsOf(a).variant as string;
      return { name, text: resolveHint(ledger, name).text, status: a.status, verdict: a.verdict, effect: a.effect, n: a.n };
    });
}

const fenced = (text: string): string[] => ["~~~", text.replaceAll("~~~", "---"), "~~~"];

export function buildWriterPrompt(
  current: string,
  failures: readonly (LiveLastAttempt & { evidence: string })[],
  tested: readonly TestedVersion[],
): string {
  const out = ["# Current guidance", "", ...fenced(current), "", "# Rejected fixes, most recent first"];
  failures.forEach((f, i) => {
    const diff = changedLines(f.diff ?? "").slice(0, WRITER_DIFF_CHARS);
    const body = [`Rule: ${f.ruleKey}`, `Reason: ${f.reasonCode ?? ""}`, "What broke:", f.evidence, "Changed lines:", diff];
    out.push("", `## Failure ${i + 1}`, "", ...fenced(body.join("\n")));
  });
  if (tested.length > 0) {
    out.push("", "# Earlier versions already tested, do not repeat them");
    for (const t of tested) {
      const result = `Result: ${t.status}, verdict ${t.verdict ?? "n/a"}, effect ${t.effect ?? "n/a"} points, n ${t.n ?? "n/a"}`;
      out.push("", `## ${t.name}`, "", result, ...fenced(t.text));
    }
  }
  return `${out.join("\n")}\n`;
}

const answerSchema = z.object({
  guidance: z.string().trim().min(1),
  reason: z.string().trim().min(1).max(500),
});

type Parsed = { ok: true; guidance: string; reason: string } | { ok: false; checks: string[] };

function parseAnswer(text: string): Parsed {
  let json: unknown;
  try {
    json = JSON.parse(stripFence(text));
  } catch {
    return { ok: false, checks: ["answer_not_json"] };
  }
  const parsed = answerSchema.safeParse(json);
  return parsed.success ? { ok: true, ...parsed.data } : { ok: false, checks: ["answer_bad_shape"] };
}

/** Every crew hint text stored so far, and the next free `crew-<n>` number. */
function crewVersions(ledger: Ledger): { texts: string[]; next: number } {
  const texts: string[] = [];
  let highest = 0;
  for (const a of listAdaptations(ledger)) {
    const p = paramsOf(a);
    const n = a.kind === "prompt_hint" ? crewNumber(p.variant) : null;
    if (n === null) continue;
    highest = Math.max(highest, n);
    if (typeof p.text === "string") texts.push(p.text);
  }
  return { texts, next: highest + 1 };
}

export interface WriterDeps {
  ask: AskWriter;
  modelId: string;
  prices: Prices;
  runId: string | null;
  dryRun?: boolean;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export type WriteResult =
  | { status: "not_enough_failures"; found: number }
  | ({ status: "rejected_by_checks"; checks: string[] } & Usage)
  | ({
      status: "written";
      stored: boolean;
      variant: string;
      basedOn: string;
      oldText: string;
      guidance: string;
      reason: string;
      trainItemIds: string[];
    } & Usage);

function store(ledger: Ledger, deps: WriterDeps, written: Extract<WriteResult, { status: "written" }>): string {
  return ledger.db
    .transaction(() => {
      const variant = `crew-${crewVersions(ledger).next}`;
      const { basedOn, guidance, reason, trainItemIds, inputTokens, outputTokens } = written;
      recordAdaptation(ledger, {
        kind: "prompt_hint",
        name: `${HINT_NAME_PREFIX} ${variant}`,
        params: { variant, text: guidance, author: "crew", basedOn, trainItemIds },
        status: "candidate",
        evidenceLabel: null,
        verdict: null,
        effect: null,
        ciLow: null,
        ciHigh: null,
        n: null,
        note: reason,
      });
      recordEvent(ledger, {
        runId: deps.runId,
        type: "hint_written",
        detail: { variant, reason, trainItemIds, inputTokens, outputTokens, costUsd: written.costUsd },
      });
      return variant;
    })
    .immediate();
}

/** Asks the writer for new guidance from the rejected live fixes and stores it as a candidate, not yet in use. */
export async function writeGuidance(ledger: Ledger, deps: WriterDeps): Promise<WriteResult> {
  const selected = selectFailures(listLiveLastAttempts(ledger));
  if (selected.length < MIN_FAILURES) return { status: "not_enough_failures", found: selected.length };
  const failures = selected.map((f) => ({
    ...f,
    evidence: failureEvidence(listSteps(ledger, f.itemId, f.attempt), f.reasonCode as string),
  }));
  const current = resolveHint(ledger, effectiveHint(ledger));
  const versions = crewVersions(ledger);
  const limits = {
    current: current.text,
    earlier: [...Object.values(HINTS), ...versions.texts],
    itemIds: selected.map((f) => f.itemId),
    files: selected.flatMap((f) => [f.file, basename(f.file)]),
  };
  const prompt = buildWriterPrompt(current.text, failures, testedVersions(ledger));
  const usage: Usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  let checks: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const retry = attempt === 0 ? "" : `\nYour previous answer failed these checks: ${checks.join(", ")}. Answer again and fix them.\n`;
    const answer = await deps.ask(prompt + retry);
    usage.inputTokens += answer.inputTokens;
    usage.outputTokens += answer.outputTokens;
    usage.costUsd = costUsd(deps.prices, usage.inputTokens, usage.outputTokens);
    const parsed = parseAnswer(answer.text);
    if (!parsed.ok) {
      checks = parsed.checks;
      continue;
    }
    checks = checkGuidance(parsed.guidance, limits);
    if (checks.length > 0) continue;
    const written = {
      status: "written" as const,
      stored: deps.dryRun !== true,
      variant: `crew-${versions.next}`,
      basedOn: current.name,
      oldText: current.text,
      guidance: parsed.guidance,
      reason: parsed.reason,
      trainItemIds: selected.map((f) => f.itemId),
      ...usage,
    };
    if (written.stored) written.variant = store(ledger, deps, written);
    return written;
  }
  return { status: "rejected_by_checks", checks, ...usage };
}

export function formatWriteResult(r: WriteResult): string {
  if (r.status === "not_enough_failures") {
    return `not enough failures: found ${r.found}, need at least ${MIN_FAILURES}; nothing written\n`;
  }
  if (r.status === "rejected_by_checks") return `rejected by checks: ${r.checks.join(", ")}; nothing stored\n`;
  return [
    `${r.variant}${r.stored ? " stored as a candidate" : " (dry run, not stored)"}`,
    "",
    `Old (${r.basedOn}):`,
    r.oldText,
    "",
    "New:",
    r.guidance,
    "",
    `Reason: ${r.reason}`,
    `Learned from: ${r.trainItemIds.join(", ")}`,
    "",
  ].join("\n");
}
