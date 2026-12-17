import {
  AgentWorkflowRunner,
  defineTool,
  defineWorkflow,
  OmegaRuntime,
  toolStep,
  ToolRegistry,
} from "@future-agi/omega-core";
import { getItemRunId, getStep, recordEvent, writeOutcome, type Json, type Ledger, type OutcomeDetail } from "../ledger/db.js";
import { describeStepResult } from "../log-line.js";
import { runStep, type StepOutput } from "./step.js";

export const ATTEMPT_STEPS = [
  "claimed",
  "worktree",
  "fixed",
  "local_checks",
  "pushed",
  "pr_opened",
  "sonar_checked",
  "verdict",
] as const;

export type AttemptStepName = (typeof ATTEMPT_STEPS)[number];

export interface AttemptTarget {
  itemId: string;
  attempt: number;
  runId?: string | null;
}

export interface StepContext extends AttemptTarget {
  ledger: Ledger;
  runId: string | null;
  prior: (step: AttemptStepName) => Json | null;
}

export type StepFn = (ctx: StepContext) => Promise<StepOutput> | StepOutput;

export type AttemptDeps = Record<AttemptStepName, StepFn>;

const GATED_STEPS: readonly AttemptStepName[] = [
  "local_checks",
  "pushed",
  "pr_opened",
  "sonar_checked",
];

export function isNotOk(result: Json | null | undefined): boolean {
  return (
    typeof result === "object" &&
    result !== null &&
    !Array.isArray(result) &&
    result.ok === false
  );
}

export function shouldSkipOnEntry(step: AttemptStepName, ctx: StepContext): boolean {
  if (step !== "claimed" && isNotOk(ctx.prior("claimed"))) return true;
  if (!GATED_STEPS.includes(step)) return false;
  return isNotOk(ctx.prior("fixed")) || isNotOk(ctx.prior("local_checks"));
}

export interface AttemptOptions {
  readDetail?: (ctx: StepContext) => Promise<OutcomeDetail>;
}

export async function executeAttemptStep(
  ledger: Ledger,
  deps: AttemptDeps,
  step: AttemptStepName,
  target: AttemptTarget,
  options: AttemptOptions = {},
): Promise<Json> {
  const runId = target.runId ?? getItemRunId(ledger, target.itemId);
  const ctx: StepContext = {
    ...target,
    ledger,
    runId,
    prior: (name) => getStep(ledger, { ...target, step: name })?.result ?? null,
  };
  return runStep(ledger, { ...target, step, runId }, async () => {
    if (shouldSkipOnEntry(step, ctx)) {
      return { status: "skipped", result: { reason: "earlier_step_failed" } };
    }
    const output = await deps[step](ctx);
    if (step === "verdict") {
      const detail = options.readDetail ? await options.readDetail(ctx) : undefined;
      recordVerdictOutcome(ledger, target, output.result, detail);
    }
    recordEvent(ledger, {
      runId,
      type: "step_done",
      itemId: target.itemId,
      attempt: target.attempt,
      step,
      detail: describeStepResult(step, output.status ?? "done", output.result),
    });
    return output;
  });
}

function recordVerdictOutcome(
  ledger: Ledger,
  target: AttemptTarget,
  result: Json,
  detail?: OutcomeDetail,
): void {
  const body = typeof result === "object" && result !== null && !Array.isArray(result) ? result : {};
  writeOutcome(
    ledger,
    {
      itemId: target.itemId,
      attempt: target.attempt,
      verdict: typeof body.verdict === "string" ? body.verdict : "rejected",
      reasonCode: typeof body.reason_code === "string" ? body.reason_code : null,
    },
    detail,
  );
}

export function buildAttemptWorkflow(
  ledger: Ledger,
  deps: AttemptDeps,
  target: AttemptTarget,
  options: AttemptOptions = {},
) {
  const tools = ATTEMPT_STEPS.map((step) =>
    defineTool({
      name: `attempt_${step}`,
      description: `Run the ${step} step of an attempt through the ledger.`,
      inputSchema: { type: "object", properties: {} },
      mutating: true,
      async execute() {
        return { result: await executeAttemptStep(ledger, deps, step, target, options) };
      },
    }),
  );
  const workflow = defineWorkflow({
    name: "attempt",
    steps: ATTEMPT_STEPS.map((step, i) => toolStep(step, tools[i]!, { input: {} })),
  });
  return { workflow, tools };
}

export interface AttemptRunResult {
  status: string;
  steps: Record<string, Json>;
}

export async function runAttempt(
  ledger: Ledger,
  deps: AttemptDeps,
  target: AttemptTarget,
  options: AttemptOptions = {},
): Promise<AttemptRunResult> {
  const { workflow, tools } = buildAttemptWorkflow(ledger, deps, target, options);
  const registry = new ToolRegistry();
  for (const tool of tools) registry.register(tool);
  const runtime = new OmegaRuntime({ tools: registry });
  const runner = new AgentWorkflowRunner({ runtime, journal: false });
  const out = await runner.run(workflow.workflow, { input: {} });
  if (out.status !== "succeeded") {
    throw new Error(`attempt workflow ${out.status}: ${JSON.stringify(out.output)}`);
  }
  const steps: Record<string, Json> = {};
  for (const step of ATTEMPT_STEPS) {
    steps[step] = getStep(ledger, { ...target, step })?.result ?? null;
  }
  return { status: out.status, steps };
}
