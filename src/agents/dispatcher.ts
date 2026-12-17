import { execFile } from "node:child_process";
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
import { z } from "zod";
import {
  hasRankedQueued,
  listPlanCandidates,
  recordEvent,
  setPlanRanks,
  type ItemRow,
  type Json,
  type Ledger,
} from "../ledger/db.js";
import { ruleRecord } from "../memory/record.js";
import { GIT_BIN } from "../system-bins.js";

export const PLAN_SIZE = 20;
export const PLAN_TIMEOUT_MS = 60_000;
const SEVERITY_ORDER = ["BLOCKER", "CRITICAL", "MAJOR", "MINOR", "INFO"];

export interface Prices {
  inputPerMillion: number;
  outputPerMillion: number;
}

export interface DispatcherDeps {
  provider: ModelProvider;
  modelId: string;
  prices: Prices;
  runId: string | null;
  targetDir: string;
  timeoutMs?: number;
  fileLines?: (item: ItemRow) => Promise<number | null>;
}

export interface PlanInputItem {
  id: string;
  rule: string;
  file: string;
  issues: number;
  severity: string | null;
  fileLines: number | null;
  record: Json;
}

export interface PlanOrderEntry {
  id: string;
  reason: string;
}

export interface PlanResult {
  source: "model" | "fallback";
  order: PlanOrderEntry[];
  errorKind?: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

const orderSchema = z.object({
  order: z.array(z.object({ id: z.string(), reason: z.string() })),
});

export class PlanTimeoutError extends Error {
  constructor() {
    super("model call timed out");
    this.name = "PlanTimeoutError";
  }
}

export function severityRank(severity: string | null): number {
  const i = SEVERITY_ORDER.indexOf((severity ?? "").toUpperCase());
  return i < 0 ? SEVERITY_ORDER.length : i;
}

/** Severity order, then the given (rowid) order. */
export function fallbackOrder(items: readonly ItemRow[]): PlanOrderEntry[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => severityRank(a.item.severity) - severityRank(b.item.severity) || a.index - b.index)
    .map(({ item }) => ({ id: item.id, reason: "fallback: severity order" }));
}

export function stripFence(text: string): string {
  const t = text.trim();
  if (t.length < 6 || !t.startsWith("```") || !t.endsWith("```")) return t;
  let inner = t.slice(3, -3);
  if (inner.startsWith("json")) inner = inner.slice(4);
  return inner.trim();
}

/** Parses and checks the model's answer. Throws on bad JSON, unknown ids or repeated ids. Missing ids are appended. */
export function parseOrder(text: string, items: readonly ItemRow[]): PlanOrderEntry[] {
  const parsed = orderSchema.parse(JSON.parse(stripFence(text)));
  const known = new Set(items.map((i) => i.id));
  const seen = new Set<string>();
  for (const entry of parsed.order) {
    if (!known.has(entry.id)) throw new Error("unknown id in order");
    if (seen.has(entry.id)) throw new Error("repeated id in order");
    seen.add(entry.id);
  }
  const rest = fallbackOrder(items.filter((i) => !seen.has(i.id)));
  return [...parsed.order, ...rest];
}

export function costUsd(prices: Prices, inputTokens: number, outputTokens: number): number {
  return (inputTokens * prices.inputPerMillion + outputTokens * prices.outputPerMillion) / 1_000_000;
}

export function errorKind(e: unknown): string {
  if (e instanceof PlanTimeoutError) return "timeout";
  if (e instanceof SyntaxError) return "bad_json";
  if (e instanceof z.ZodError) return "bad_shape";
  if (e instanceof Error && /unknown id|repeated id/.test(e.message)) return "invalid_ids";
  if (e instanceof Error && e.name === "ModelCallError") return "model_error";
  return "model_error";
}

function countLines(text: string): number {
  if (text === "") return 0;
  return text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length;
}

export function gitFileLines(targetDir: string, item: ItemRow): Promise<number | null> {
  if (item.baseSha === null) return Promise.resolve(null);
  return new Promise((done) => {
    execFile(
      GIT_BIN,
      ["-C", targetDir, "show", `${item.baseSha}:${item.file}`],
      { maxBuffer: 32 * 1024 * 1024 },
      (err, stdout) => done(err ? null : countLines(String(stdout))),
    );
  });
}

function loadInstructions(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return readFileSync(resolve(here, "..", "..", "prompts", "dispatcher.md"), "utf8");
}

interface Captured {
  text: string;
  inputTokens: number;
  outputTokens: number;
  timedOut: boolean;
}

function wrapProvider(inner: ModelProvider, timeoutMs: number, captured: Captured): ModelProvider {
  const generate = async (request: ModelRequest): Promise<ModelResponse> => {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        captured.timedOut = true;
        reject(new PlanTimeoutError());
      }, timeoutMs);
    });
    try {
      const response = await Promise.race([inner.generate(request), timeout]);
      captured.text = typeof response.content === "string" ? response.content : JSON.stringify(response.content);
      captured.inputTokens += response.usage?.inputTokens ?? 0;
      captured.outputTokens += response.usage?.outputTokens ?? 0;
      return response;
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    id: inner.id,
    supports: inner.supports,
    honorsMaxOutputTokens: inner.honorsMaxOutputTokens,
    generate,
  } as ModelProvider;
}

async function buildInput(ledger: Ledger, deps: DispatcherDeps, items: readonly ItemRow[]): Promise<PlanInputItem[]> {
  const lines = deps.fileLines ?? ((item: ItemRow) => gitFileLines(deps.targetDir, item));
  const out: PlanInputItem[] = [];
  for (const item of items) {
    out.push({
      id: item.id,
      rule: item.ruleKey,
      file: item.file,
      issues: item.issueKeys.length,
      severity: item.severity,
      fileLines: await lines(item).catch(() => null),
      record: ruleRecord(ledger, item.ruleKey) as unknown as Json,
    });
  }
  return out;
}

async function askModel(deps: DispatcherDeps, input: PlanInputItem[], items: readonly ItemRow[]) {
  const captured: Captured = { text: "", inputTokens: 0, outputTokens: 0, timedOut: false };
  const provider = wrapProvider(deps.provider, deps.timeoutMs ?? PLAN_TIMEOUT_MS, captured);
  const providers = new ProviderRegistry().register(provider);
  const workflow = defineWorkflow({
    name: "plan",
    steps: [
      agentStep(
        "plan",
        { id: "dispatcher", name: "dispatcher", instructions: loadInstructions(), model: provider.id },
        { inline: true },
      ),
    ],
  });
  const runtime = new OmegaRuntime({ providers });
  const runner = new AgentWorkflowRunner({ runtime, journal: false });
  try {
    const out = await runner.run(workflow.workflow, { input: JSON.stringify(input) });
    if (out.status !== "succeeded") {
      throw new Error(`plan workflow ${out.status}`);
    }
    return { order: parseOrder(captured.text, items), captured };
  } catch (e) {
    throw Object.assign(e instanceof Error ? e : new Error(String(e)), { captured });
  }
}

/** Plans the next queued items and stores plan_rank. Returns null when a ranked queued item already exists. */
export async function planQueue(
  ledger: Ledger,
  deps: DispatcherDeps,
  pausedRules: Iterable<string>,
  options: { store?: boolean } = {},
): Promise<PlanResult | null> {
  const store = options.store ?? true;
  const paused = [...pausedRules];
  if (store && hasRankedQueued(ledger, paused)) return null;
  const items = listPlanCandidates(ledger, paused, PLAN_SIZE);
  if (items.length === 0) return null;
  const input = await buildInput(ledger, deps, items);

  let result: PlanResult;
  try {
    const { order, captured } = await askModel(deps, input, items);
    result = {
      source: "model",
      order,
      inputTokens: captured.inputTokens,
      outputTokens: captured.outputTokens,
      costUsd: costUsd(deps.prices, captured.inputTokens, captured.outputTokens),
    };
  } catch (e) {
    const captured = (e as { captured?: Captured }).captured;
    const inputTokens = captured?.inputTokens ?? 0;
    const outputTokens = captured?.outputTokens ?? 0;
    result = {
      source: "fallback",
      order: fallbackOrder(items),
      errorKind: captured?.timedOut ? "timeout" : errorKind(e),
      inputTokens,
      outputTokens,
      costUsd: costUsd(deps.prices, inputTokens, outputTokens),
    };
  }
  if (!store) return result;

  const write = ledger.db.transaction(() => {
    setPlanRanks(ledger, result.order.map((o) => o.id));
    if (result.source === "model") {
      recordEvent(ledger, {
        runId: deps.runId,
        type: "dispatcher_order",
        detail: {
          order: result.order.map((o) => ({ id: o.id, reason: o.reason })),
          model: deps.modelId,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          costUsd: result.costUsd,
        },
      });
    } else {
      recordEvent(ledger, {
        runId: deps.runId,
        type: "dispatcher_fallback",
        detail: {
          kind: result.errorKind ?? "model_error",
          model: deps.modelId,
          order: result.order.map((o) => o.id),
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          costUsd: result.costUsd,
        },
      });
    }
  });
  write();
  return result;
}
