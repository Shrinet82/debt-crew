import { createBedrockProvider } from "@future-agi/omega-core";
import type { ModelProvider } from "@future-agi/omega-core";
import type { FileConfig } from "./config.js";

export const MODEL_CALL_TIMEOUT_MS = 60_000;

type EnvLike = Record<string, string | undefined>;

/** The Omega model provider for `models.agent`, with a total timeout per call. */
export function createAgentModel(config: Pick<FileConfig, "models">, env: EnvLike): ModelProvider {
  const spec = config.models.agent;
  const sep = spec.indexOf(":");
  const kind = sep < 0 ? "" : spec.slice(0, sep);
  if (kind !== "bedrock") throw new Error(`unsupported model provider: ${kind || spec}`);
  return createBedrockProvider({
    model: spec.slice(sep + 1),
    id: spec,
    env,
    profile: env.AWS_PROFILE || undefined,
    timeoutMs: MODEL_CALL_TIMEOUT_MS,
    totalTimeoutMs: MODEL_CALL_TIMEOUT_MS,
  });
}
