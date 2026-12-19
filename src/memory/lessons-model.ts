import { AgentWorkflowRunner, agentStep, defineWorkflow, OmegaRuntime, ProviderRegistry } from "@future-agi/omega-core";
import type { ModelProvider, ModelRequest, ModelResponse } from "@future-agi/omega-core";
import type { AskLesson } from "./lessons.js";

export const LESSON_TIMEOUT_MS = 60_000;

const INSTRUCTIONS =
  "You write short lessons for a code-fixing agent from its rejected attempts. Each lesson comes from one failed attempt and its evidence. Answer with one lesson of at most 2 sentences, in the form \"Do not <the specific construct or change that was made>, because <what broke, from the evidence>; instead <a concrete alternative that keeps the same matches>.\" Name the construct; no general advice, no preamble, no lists, no code fences.";

/** Builds the model call for one lesson, run as an Omega agent step on the given provider. */
export function createLessonAsk(inner: ModelProvider, timeoutMs: number = LESSON_TIMEOUT_MS): AskLesson {
  return async (prompt) => {
    const tally = { text: "", inputTokens: 0, outputTokens: 0 };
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
      name: "lesson",
      steps: [
        agentStep("lesson", { id: "lesson-writer", name: "lesson-writer", instructions: INSTRUCTIONS, model: provider.id }, { inline: true }),
      ],
    });
    const runtime = new OmegaRuntime({ providers: new ProviderRegistry().register(provider) });
    const runner = new AgentWorkflowRunner({ runtime, journal: false });
    const out = await runner.run(workflow.workflow, { input: prompt });
    if (out.status !== "succeeded") throw new Error(`lesson workflow ${out.status}`);
    return { text: tally.text, inputTokens: tally.inputTokens, outputTokens: tally.outputTokens };
  };
}
