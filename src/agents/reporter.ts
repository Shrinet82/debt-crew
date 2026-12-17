import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AgentWorkflowRunner,
  agentStep,
  defineWorkflow,
  OmegaRuntime,
  ProviderRegistry,
} from "@future-agi/omega-core";
import type { ModelProvider, ModelRequest, ModelResponse } from "@future-agi/omega-core";
import { recordEvent, type Ledger } from "../ledger/db.js";
import type { ReportFacts } from "../report/facts.js";
import { costUsd, type Prices } from "./dispatcher.js";

export const REPORT_TIMEOUT_MS = 60_000;
export const MAX_SUMMARY_WORDS = 80;

const NUMBER_WORDS = [
  "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen",
  "eighteen", "nineteen", "twenty",
];
const NUMBER_WORD_RE = new RegExp(`\\b(?:${NUMBER_WORDS.join("|")})\\b`, "i");
const NUMBER_RE = /\d+(?:\.\d+)?%?/g;

export function numbersIn(text: string): { plain: Set<number>; percent: Set<number> } {
  const plain = new Set<number>();
  const percent = new Set<number>();
  for (const m of text.match(NUMBER_RE) ?? []) {
    if (m.endsWith("%")) percent.add(Number(m.slice(0, -1)));
    else plain.add(Number(m));
  }
  return { plain, percent };
}

/** True when the paragraph has no number words and every number appears in the facts. */
export function checkNumbers(paragraph: string, facts: unknown): boolean {
  if (NUMBER_WORD_RE.test(paragraph)) return false;
  const allowed = numbersIn(JSON.stringify(facts));
  const used = numbersIn(paragraph);
  for (const n of used.plain) if (!allowed.plain.has(n)) return false;
  for (const n of used.percent) if (!allowed.percent.has(n)) return false;
  return true;
}

export interface ReporterDeps {
  provider: ModelProvider;
  modelId: string;
  prices: Prices;
  runId: string;
  timeoutMs?: number;
}

export interface SummaryResult {
  summary: string | null;
  passed: boolean;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

class ReportTimeoutError extends Error {}

function loadInstructions(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return readFileSync(resolve(here, "..", "..", "prompts", "reporter.md"), "utf8");
}

async function callModel(
  deps: ReporterDeps,
  facts: ReportFacts,
  tally: { text: string; input: number; output: number },
): Promise<void> {
  const timeoutMs = deps.timeoutMs ?? REPORT_TIMEOUT_MS;
  const inner = deps.provider;
  const provider = {
    id: inner.id,
    supports: inner.supports,
    honorsMaxOutputTokens: inner.honorsMaxOutputTokens,
    async generate(request: ModelRequest): Promise<ModelResponse> {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ReportTimeoutError("model call timed out")), timeoutMs);
      });
      try {
        const response = await Promise.race([inner.generate(request), timeout]);
        tally.text = typeof response.content === "string" ? response.content : JSON.stringify(response.content);
        tally.input += response.usage?.inputTokens ?? 0;
        tally.output += response.usage?.outputTokens ?? 0;
        return response;
      } finally {
        clearTimeout(timer);
      }
    },
  } as ModelProvider;
  const workflow = defineWorkflow({
    name: "report",
    steps: [
      agentStep(
        "report",
        { id: "reporter", name: "reporter", instructions: loadInstructions(), model: provider.id },
        { inline: true },
      ),
    ],
  });
  const runtime = new OmegaRuntime({ providers: new ProviderRegistry().register(provider) });
  const runner = new AgentWorkflowRunner({ runtime, journal: false });
  const out = await runner.run(workflow.workflow, { input: JSON.stringify(facts) });
  if (out.status !== "succeeded") throw new Error(`report workflow ${out.status}`);
}

/** Asks the reporter agent for the summary; null when the call fails or the paragraph fails a check. */
export async function writeSummary(ledger: Ledger, deps: ReporterDeps, facts: ReportFacts): Promise<SummaryResult> {
  const tally = { text: "", input: 0, output: 0 };
  let summary: string | null = null;
  let error: string | null = null;
  try {
    await callModel(deps, facts, tally);
    const text = tally.text.trim();
    if (text === "") error = "empty";
    else if (text.split(/\s+/).length > MAX_SUMMARY_WORDS) error = "too_long";
    else if (!checkNumbers(text, facts)) error = "number_check";
    else summary = text;
  } catch (e) {
    error = e instanceof ReportTimeoutError ? "timeout" : "model_error";
  }
  const cost = costUsd(deps.prices, tally.input, tally.output);
  recordEvent(ledger, {
    runId: deps.runId,
    type: "report_summary",
    detail: {
      called: true,
      model: deps.modelId,
      inputTokens: tally.input,
      outputTokens: tally.output,
      costUsd: cost,
      passed: summary !== null,
      error,
    },
  });
  return { summary, passed: summary !== null, inputTokens: tally.input, outputTokens: tally.output, costUsd: cost };
}
