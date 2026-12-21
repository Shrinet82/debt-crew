import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelProvider } from "@future-agi/omega-core";
import { configSchema } from "../src/config.js";
import { buildReports, dispatchStatus } from "../src/dashboard/reports.js";
import { dispatchCell, reportsPage } from "../src/dashboard/reports-page.js";
import { ALL_RANGE } from "../src/dashboard/range.js";
import { closeLedger, createRun, listEvents, openLedger, type Ledger } from "../src/ledger/db.js";
import { capBody, dispatchReport, PAYLOAD_BODY_LIMIT, reportTitle } from "../src/report/github-issue.js";
import { resendReport, runReport, sendDispatch, wasDispatched } from "../src/report/run.js";

const TOKEN = "ghp_SECRET_TOKEN_123";
const REPORT = "# Morning report for night-1\n\nRun night-1 (night) started 2026-01-02T01:30:00.000+05:30.\n\nTried 5, kept 3, rejected 2.\n";

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(status = 204, calls: Call[] = []): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return { ok: status < 400, status } as Response;
  }) as unknown as typeof fetch;
}

describe("reportTitle and capBody", () => {
  it("formats the title from the report", () => {
    expect(reportTitle(REPORT)).toBe("Night report · 2026-01-02 · 3/5 kept");
    expect(reportTitle("nothing")).toBe("Night report · ? · ?/? kept");
  });

  it("leaves a short body and truncates a long one with a note", () => {
    expect(capBody("short")).toBe("short");
    const cut = capBody("x".repeat(PAYLOAD_BODY_LIMIT + 500));
    expect(cut).toHaveLength(PAYLOAD_BODY_LIMIT);
    expect(cut).toContain("truncated");
    expect(cut).toContain("dashboard");
  });
});

describe("dispatchReport", () => {
  it("posts the dispatch with the payload shape", async () => {
    const calls: Call[] = [];
    const r = await dispatchReport("o/r", TOKEN, "night-1", REPORT, fakeFetch(204, calls));
    expect(r).toEqual({ ok: true, status: 204 });
    expect(calls[0]!.url).toBe("https://api.github.com/repos/o/r/dispatches");
    expect(calls[0]!.init.method).toBe("POST");
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      event_type: "night-report",
      client_payload: { runId: "night-1", title: "Night report · 2026-01-02 · 3/5 kept", body: REPORT },
    });
  });

  it("caps the body in the request", async () => {
    const calls: Call[] = [];
    await dispatchReport("o/r", TOKEN, "night-1", "y".repeat(100_000), fakeFetch(204, calls));
    const body = JSON.parse(String(calls[0]!.init.body)) as { client_payload: { body: string } };
    expect(body.client_payload.body.length).toBeLessThanOrEqual(PAYLOAD_BODY_LIMIT);
  });

  it("returns a failure for an error status without the token", async () => {
    const r = await dispatchReport("o/r", TOKEN, "night-1", REPORT, fakeFetch(404));
    expect(r).toEqual({ ok: false, status: 404, error: "github returned 404" });
  });

  it("returns a failure for a thrown error and redacts the token", async () => {
    const boom = (async () => {
      throw new Error(`cannot reach with ${TOKEN}`);
    }) as unknown as typeof fetch;
    const r = await dispatchReport("o/r", TOKEN, "night-1", REPORT, boom);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    const odd = (async () => {
      throw "plain";
    }) as unknown as typeof fetch;
    expect(await dispatchReport("o/r", TOKEN, "night-1", REPORT, odd)).toEqual({ ok: false, error: "plain" });
  });

  it("times out after 10 seconds", async () => {
    vi.useFakeTimers();
    try {
      const hang = ((_url: string, init: RequestInit) =>
        new Promise((_ok, fail) => {
          init.signal!.addEventListener("abort", () => fail(new Error("aborted")));
        })) as unknown as typeof fetch;
      const pending = dispatchReport("o/r", TOKEN, "night-1", REPORT, hang);
      await vi.advanceTimersByTimeAsync(10_001);
      expect(await pending).toEqual({ ok: false, error: "timed out" });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("runReport dispatch", () => {
  let dir: string;
  let ledger: Ledger;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "gh-issue-"));
    ledger = openLedger(join(dir, "l.db"), { now: () => "2026-01-01T20:00:00.000Z" });
    createRun(ledger, "night-1", "night");
  });
  afterEach(() => closeLedger(ledger));

  const provider = {
    id: "fake",
    supports: ["text"],
    async generate() {
      return { content: "", usage: { inputTokens: 1, outputTokens: 1 } };
    },
  } as unknown as ModelProvider;
  const base = { provider, modelId: "m", prices: { inputPerMillion: 1, outputPerMillion: 1 }, repo: "o/r" };
  const notify = { repo: "o/crew", token: TOKEN };
  const events = () => listEvents(ledger, "night-1").filter((e) => e.type === "report_dispatched");

  it("does nothing when notify is unset", async () => {
    const r = await runReport(ledger, dir, "night-1", base);
    expect(r.dispatch).toBe("skipped_unset");
    expect(events()).toHaveLength(0);
  });

  it("dispatches once and records the event", async () => {
    const calls: Call[] = [];
    const deps = { ...base, notify, fetchFn: fakeFetch(204, calls) };
    expect((await runReport(ledger, dir, "night-1", deps)).dispatch).toBe("sent");
    expect((await runReport(ledger, dir, "night-1", deps)).dispatch).toBe("skipped_done");
    expect(calls).toHaveLength(1);
    expect(events()).toHaveLength(1);
    expect(events()[0]!.detail).toMatchObject({ ok: true, status: 204, repo: "o/crew" });
    expect(JSON.stringify(events())).not.toContain(TOKEN);
    expect(wasDispatched(ledger, "night-1")).toBe(true);
  });

  it("still writes the report and records the error when the dispatch fails", async () => {
    const boom = (async () => {
      throw new Error(`down ${TOKEN}`);
    }) as unknown as typeof fetch;
    const r = await runReport(ledger, dir, "night-1", { ...base, notify, fetchFn: boom });
    expect(r.dispatch).toBe("failed");
    expect(readFileSync(r.path, "utf8")).toContain("Morning report");
    expect(events()[0]!.detail).toMatchObject({ ok: false });
    expect(JSON.stringify(events())).not.toContain(TOKEN);
    expect(wasDispatched(ledger, "night-1")).toBe(false);
    const retry = await runReport(ledger, dir, "night-1", { ...base, notify, fetchFn: fakeFetch(204) });
    expect(retry.dispatch).toBe("sent");
  });

  it("resends an existing report, honoring idempotency and --force", async () => {
    expect(await resendReport(ledger, dir, "night-1", notify)).toBe("missing");
    mkdirSync(join(dir, "runs/night-1"), { recursive: true });
    writeFileSync(join(dir, "runs/night-1/report.md"), REPORT);
    const calls: Call[] = [];
    const f = fakeFetch(204, calls);
    expect(await resendReport(ledger, dir, "night-1", notify, false, f)).toBe("sent");
    expect(await resendReport(ledger, dir, "night-1", notify, false, f)).toBe("skipped_done");
    expect(await resendReport(ledger, dir, "night-1", notify, true, f)).toBe("sent");
    expect(calls).toHaveLength(2);
    expect(await resendReport(ledger, dir, "night-1", undefined)).toBe("skipped_unset");
  });

  it("sendDispatch never throws", async () => {
    const bad = { ...ledger, db: null } as unknown as Ledger;
    expect(await sendDispatch(bad, "night-1", REPORT, { notify, fetchFn: fakeFetch() })).toBe("failed");
  });

  it("shows the status on the Reports page", async () => {
    createRun(ledger, "night-2", "night");
    await sendDispatch(ledger, "night-1", REPORT, { notify, fetchFn: fakeFetch(204) });
    await sendDispatch(ledger, "night-2", REPORT, { notify, fetchFn: fakeFetch(500) });
    expect(dispatchStatus(ledger, "night-1")).toEqual({ ok: true, repo: "o/crew", error: null });
    expect(dispatchStatus(ledger, "night-2")).toMatchObject({ ok: false, error: "github returned 500" });
    expect(dispatchStatus(ledger, "none")).toBeNull();
    const ok = dispatchCell(dispatchStatus(ledger, "night-1"), "night-1").toString();
    expect(ok).toContain("emailed via GitHub issue");
    expect(ok).toContain("https://github.com/o/crew/issues?q=night-1");
    expect(dispatchCell(dispatchStatus(ledger, "night-2"), "night-2").toString()).toContain("github returned 500");
    expect(dispatchCell(null, "night-3").toString()).toContain("not sent");
    expect(dispatchCell({ ok: false, repo: null, error: null }, "x").toString()).toContain("unknown error");
    expect(dispatchCell({ ok: true, repo: null, error: null }, "x").toString()).toBe("emailed via GitHub issue");
    const data = buildReports(ledger, "o/r", ALL_RANGE);
    expect(reportsPage(data, new Set()).body.toString()).toContain("email");
  });
});

describe("notify config", () => {
  const minimal = {
    target: { repo: "o/r", installCmd: "i", buildCmd: "b", testCmd: "t", lintCmd: "l" },
    sonar: { org: "o", targetProjectKey: "k" },
    tirion: { bin: "/bin/tirion", profile: "p", model: "m" },
  };
  const parse = (notify?: unknown) => configSchema.safeParse({ ...minimal, ...(notify === undefined ? {} : { notify }) });

  it("is off when absent and fills the label", () => {
    expect(parse().success).toBe(true);
    const ok = parse({ githubIssue: { repo: "o/crew", mention: "octo-cat" } });
    expect(ok.success && ok.data.notify?.githubIssue?.label).toBe("night-report");
  });

  it("rejects a bad repo or mention", () => {
    expect(parse({ githubIssue: { repo: "nope", mention: "ok" } }).success).toBe(false);
    expect(parse({ githubIssue: { repo: "o/r", mention: "bad name" } }).success).toBe(false);
    expect(parse({ githubIssue: { repo: "o/r", mention: "a".repeat(40) } }).success).toBe(false);
    expect(parse({ githubIssue: { repo: "o/r", mention: "" } }).success).toBe(false);
  });
});

describe("night-report workflow", () => {
  const text = readFileSync(join(import.meta.dirname, "..", ".github/workflows/night-report.yml"), "utf8");
  const lines = text.split("\n");

  it("uses client_payload only in env blocks", () => {
    const hits = lines.filter((l) => l.includes("client_payload"));
    expect(hits.length).toBeGreaterThan(0);
    for (const l of hits) expect(l).toMatch(/^\s+[A-Z_]+: \$\{\{ github\.event\.client_payload\.\w+ \}\}$/);
    let inRun = false;
    let runIndent = 0;
    for (const l of lines) {
      const indent = l.length - l.trimStart().length;
      if (inRun && l.trim() !== "" && indent <= runIndent) inRun = false;
      if (inRun) {
        expect(l).not.toContain("client_payload");
        expect(l).not.toContain("${{");
      }
      if (/^\s*run:\s*\|?\s*$/.test(l)) {
        inRun = true;
        runIndent = indent;
      }
    }
  });

  it("asks only for issues: write, on repository_dispatch", () => {
    expect(text).toContain("types: [night-report]");
    const perms = lines.slice(lines.findIndex((l) => l.startsWith("permissions:")) + 1).filter((l) => /^\s+\S/.test(l));
    expect(perms[0]).toBe("  issues: write");
    expect(text.match(/permissions:/g)).toHaveLength(1);
    expect(text).toContain("GH_TOKEN: ${{ github.token }}");
  });

  it("dedups, writes the body with printf and opens the issue", () => {
    expect(text).toContain("gh issue list");
    expect(text).toContain("--state all");
    expect(text).toContain("RUN_ID");
    expect(text).toContain("printf '@%s, here is the report for %s.");
    expect(text).toContain("--body-file body.md");
    expect(text).toContain("gh label create night-report");
    expect(text).toContain("vars.NIGHT_REPORT_MENTION || github.repository_owner");
  });
});
