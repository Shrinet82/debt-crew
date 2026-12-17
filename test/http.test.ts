import { describe, expect, it } from "vitest";
import { HttpError, backoffMs, redact, requestJson } from "../src/clients/http.js";

function res(status: number, body: unknown = {}): Response {
  if (status === 204) return new Response(null, { status });
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
}

function harness(responses: (Response | Error)[], start = 0) {
  let t = start;
  const waits: number[] = [];
  let calls = 0;
  const fetchFn = (async () => {
    const r = responses[Math.min(calls++, responses.length - 1)];
    if (r instanceof Error) throw r;
    return r.clone();
  }) as typeof fetch;
  const opts = {
    sleep: async (ms: number) => {
      waits.push(ms);
      t += ms;
    },
    now: () => t,
  };
  return { fetchFn, opts, waits, calls: () => calls };
}

describe("requestJson", () => {
  it("returns parsed JSON and null for empty bodies", async () => {
    expect(await requestJson(harness([res(200, { a: 1 })]).fetchFn, "http://x")).toEqual({ a: 1 });
    expect(await requestJson(harness([res(204, "")]).fetchFn, "http://x")).toBeNull();
  });

  it("backs off 5s x 2^n on 429, 5xx and network errors", async () => {
    const h = harness([res(429), res(503), new Error("boom"), res(200, { ok: true })]);
    expect(await requestJson(h.fetchFn, "http://x", {}, h.opts)).toEqual({ ok: true });
    expect(h.waits).toEqual([5000, 10000, 20000]);
  });

  it("caps each wait at 5 minutes", async () => {
    const h = harness([res(500)]);
    await expect(requestJson(h.fetchFn, "http://x", {}, h.opts)).rejects.toMatchObject({ exhausted: true });
    expect(Math.max(...h.waits)).toBe(300000);
  });

  it("caps total waiting at 30 minutes", async () => {
    const h = harness([res(500)]);
    await expect(requestJson(h.fetchFn, "http://x", {}, h.opts)).rejects.toMatchObject({
      exhausted: true,
      status: 500,
    });
    expect(h.waits.reduce((a, b) => a + b, 0)).toBe(30 * 60000);
  });

  it("never waits past the deadline", async () => {
    const h = harness([res(500)], 1000);
    const deadline = new Date(1000 + 12000);
    await expect(requestJson(h.fetchFn, "http://x", {}, { ...h.opts, deadline })).rejects.toMatchObject({
      exhausted: true,
    });
    expect(h.waits).toEqual([5000, 7000]);
  });

  it("exhausts on network errors with status 0", async () => {
    const h = harness([new Error("down")]);
    const err = await requestJson(h.fetchFn, "http://x", {}, { ...h.opts, maxTotalMs: 5000 }).catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({ exhausted: true, status: 0 });
  });

  it.each([401, 403, 404, 422])("does not retry on %i", async (status) => {
    const h = harness([res(status)]);
    const err = await requestJson(h.fetchFn, "http://x", {}, h.opts).catch((e) => e);
    expect(err).toMatchObject({ status, exhausted: false });
    expect(h.calls()).toBe(1);
    expect(h.waits).toEqual([]);
  });

  it("redacts tokens in errors", async () => {
    const h = harness([res(401, "bad token s3cret and Bearer abc.def")]);
    const err = await requestJson(h.fetchFn, "http://x", {}, { ...h.opts, secrets: ["s3cret"] }).catch((e) => e);
    expect(err.message).not.toContain("s3cret");
    expect(err.message).not.toContain("abc.def");
    expect(err.message).toContain("[redacted]");
  });
});

describe("helpers", () => {
  it("backoffMs doubles and caps", () => {
    expect([0, 1, 2, 10].map((n) => backoffMs(n))).toEqual([5000, 10000, 20000, 300000]);
  });
  it("redact ignores empty secrets", () => {
    expect(redact("abc", [""])).toBe("abc");
  });
});
