import { request } from "node:http";
import type { JsonObject, ModelProvider, ModelRequest, ModelResponse } from "@future-agi/omega-core";

export type Scripted = ModelResponse | ((req: ModelRequest) => ModelResponse | Promise<ModelResponse>);

export interface FakeProvider extends ModelProvider {
  requests: ModelRequest[];
}

/** A provider that answers with the scripted steps in order, repeating the last one. */
export function scriptedProvider(steps: readonly Scripted[], id = "fake:chat"): FakeProvider {
  const requests: ModelRequest[] = [];
  return {
    id,
    supports: ["text"],
    requests,
    async generate(req: ModelRequest): Promise<ModelResponse> {
      requests.push(req);
      const step = steps[Math.min(requests.length - 1, steps.length - 1)];
      if (step === undefined) throw new Error("no scripted step");
      return typeof step === "function" ? step(req) : step;
    },
  };
}

let callId = 0;

export const toolCall = (name: string, args: JsonObject = {}): ModelResponse => ({
  content: "",
  toolCalls: [{ id: `call-${++callId}`, name, arguments: args }],
  usage: { inputTokens: 100, outputTokens: 10 },
});

export const answer = (text: string): ModelResponse => ({ content: text, usage: { inputTokens: 200, outputTokens: 40 } });

/** The tool results the model was sent in a request, parsed. */
export function toolResultsIn(req: ModelRequest | undefined): Record<string, unknown>[] {
  return (req?.messages ?? [])
    .filter((m) => m.role === "tool")
    .map((m) => JSON.parse(typeof m.content === "string" ? m.content : JSON.stringify(m.content)) as Record<string, unknown>);
}

export interface RawResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

export interface RawRequest {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  /** Written in these chunks without a content-length when an array. */
  body?: string | string[];
}

/** A raw HTTP request, so Host and Origin can be set. */
export function rawRequest(base: string, r: RawRequest): Promise<RawResponse> {
  const url = new URL(r.path ?? "/api/ask", base);
  return new Promise((ok, fail) => {
    const req = request(
      { host: url.hostname, port: url.port, path: url.pathname + url.search, method: r.method ?? "POST", headers: r.headers ?? {} },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (body += c));
        res.on("end", () => ok({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", fail);
    for (const chunk of Array.isArray(r.body) ? r.body : r.body === undefined ? [] : [r.body]) req.write(chunk);
    req.end();
  });
}
