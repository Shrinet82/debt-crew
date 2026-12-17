import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ATTEMPT_STEPS, type AttemptDeps, type AttemptStepName } from "../../src/crew/attempt.js";

export interface FakeOptions {
  dir: string;
  failAt?: "fixed" | "local_checks" | null;
}

export function sideEffectFile(dir: string, step: string): string {
  return join(dir, `${step}.log`);
}

export function countSideEffects(dir: string, step: string): number {
  const file = sideEffectFile(dir, step);
  if (!existsSync(file)) return 0;
  return readFileSync(file, "utf8").split("\n").filter(Boolean).length;
}

export function makeFakeDeps(options: FakeOptions): AttemptDeps {
  const deps = {} as AttemptDeps;
  for (const step of ATTEMPT_STEPS as readonly AttemptStepName[]) {
    deps[step] = (ctx) => {
      appendFileSync(sideEffectFile(options.dir, step), `${ctx.itemId}:${ctx.attempt}\n`);
      if (step === "verdict") {
        const failed = options.failAt != null;
        return {
          result: failed
            ? { verdict: "rejected", reason_code: `${options.failAt}_failed` }
            : { verdict: "kept", reason_code: "ok" },
        };
      }
      return { result: { ok: options.failAt !== step } };
    };
  }
  return deps;
}
