import {
  finishStep,
  getStep,
  recordEvent,
  startStep,
  type Json,
  type Ledger,
  type StepKey,
} from "../ledger/db.js";

export interface StepOutput {
  status?: "done" | "skipped";
  result: Json;
}

export type CrashPoint = "before" | "after_side_effect";

export interface StepKeyWithRun extends StepKey {
  runId?: string | null;
}

export function crashHook(
  step: string,
  point: CrashPoint,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (env.DEBT_CREW_CRASH_AT === `${step}:${point}`) {
    process.kill(process.pid, "SIGKILL");
  }
}

export async function runStep(
  ledger: Ledger,
  key: StepKeyWithRun,
  fn: () => Promise<StepOutput> | StepOutput,
): Promise<Json> {
  const { runId, ...stepKey } = key;
  const existing = getStep(ledger, stepKey);
  if (existing && (existing.status === "done" || existing.status === "skipped")) {
    recordEvent(ledger, {
      runId,
      type: "skipped_done",
      itemId: key.itemId,
      attempt: key.attempt,
      step: key.step,
    });
    return existing.result;
  }
  startStep(ledger, stepKey);
  crashHook(key.step, "before");
  const output = await fn();
  crashHook(key.step, "after_side_effect");
  finishStep(ledger, stepKey, output.status ?? "done", output.result);
  return output.result;
}
