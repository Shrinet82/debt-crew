import { describe, expect, it } from "vitest";
import { createGithubClient } from "../src/clients/github.js";

interface Rec {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
}

function fake(handler: (r: Rec) => { status?: number; body?: unknown }) {
  const requests: Rec[] = [];
  const fetchFn = (async (input: string, init: RequestInit) => {
    const rec: Rec = {
      method: init.method ?? "GET",
      url: new URL(input),
      headers: init.headers as Record<string, string>,
      body: init.body ? JSON.parse(init.body as string) : undefined,
    };
    requests.push(rec);
    const out = handler(rec);
    const status = out.status ?? 200;
    return new Response(status === 204 || out.body === undefined ? null : JSON.stringify(out.body), { status });
  }) as unknown as typeof fetch;
  return { fetchFn, requests };
}

const pull = (n: number, labels: string[], merged = false) => ({
  number: n,
  state: "closed",
  merged_at: merged ? "2026-01-01" : null,
  labels: labels.map((name) => ({ name })),
  head: { ref: `debt-crew/${n}` },
});

describe("github client", () => {
  it("sends the required headers and finds pull requests by head", async () => {
    const f = fake(() => ({ body: [pull(1, ["debt-crew"], true)] }));
    const c = createGithubClient({ token: "tok", repo: "me/repo", fetchFn: f.fetchFn });
    const res = await c.findPullRequestsByHead("debt-crew/x");
    expect(res).toEqual([{ number: 1, state: "closed", merged: true, labels: ["debt-crew"], head: "debt-crew/1" }]);
    const r = f.requests[0];
    expect(r.method).toBe("GET");
    expect(r.url.pathname).toBe("/repos/me/repo/pulls");
    expect(r.url.searchParams.get("head")).toBe("me:debt-crew/x");
    expect(r.url.searchParams.get("state")).toBe("all");
    expect(r.headers).toMatchObject({
      Authorization: "Bearer tok",
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "debt-crew",
    });
  });

  it("opens a ready pull request", async () => {
    const f = fake(() => ({ status: 201, body: { number: 9, html_url: "https://gh/9" } }));
    const c = createGithubClient({ token: "t", repo: "me/repo", fetchFn: f.fetchFn });
    const out = await c.openPullRequest({ head: "debt-crew/a", base: "main", title: "T", body: "B" });
    expect(out).toEqual({ number: 9, url: "https://gh/9" });
    expect(f.requests[0].method).toBe("POST");
    expect(f.requests[0].body).toEqual({ head: "debt-crew/a", base: "main", title: "T", body: "B", draft: false });
  });

  it("adds labels, closes pull requests", async () => {
    const f = fake(() => ({ body: {} }));
    const c = createGithubClient({ token: "t", repo: "me/repo", fetchFn: f.fetchFn });
    await c.ensureLabels(5, ["debt-crew", "x"]);
    await c.closePullRequest(5);
    expect(f.requests[0]).toMatchObject({ method: "POST", body: { labels: ["debt-crew", "x"] } });
    expect(f.requests[0].url.pathname).toBe("/repos/me/repo/issues/5/labels");
    expect(f.requests[1]).toMatchObject({ method: "PATCH", body: { state: "closed" } });
    expect(f.requests[1].url.pathname).toBe("/repos/me/repo/pulls/5");
  });

  it("deletes branches and tolerates 404 and 422", async () => {
    const f = fake(() => ({ status: 204 }));
    const c = createGithubClient({ token: "t", repo: "me/repo", fetchFn: f.fetchFn });
    await c.deleteBranch("debt-crew/a");
    expect(f.requests[0].method).toBe("DELETE");
    expect(f.requests[0].url.pathname).toBe("/repos/me/repo/git/refs/heads/debt-crew/a");
    for (const status of [404, 422]) {
      const g = fake(() => ({ status, body: { message: "gone" } }));
      await createGithubClient({ token: "t", repo: "me/repo", fetchFn: g.fetchFn }).deleteBranch("b");
    }
    const h = fake(() => ({ status: 403, body: {} }));
    await expect(createGithubClient({ token: "t", repo: "me/repo", fetchFn: h.fetchFn }).deleteBranch("b")).rejects.toThrow();
  });

  it("lists crew pull requests across pages", async () => {
    const f = fake((r) => {
      const page = Number(r.url.searchParams.get("page"));
      if (page === 1) {
        return { body: Array.from({ length: 100 }, (_, i) => pull(i + 1, i === 0 ? ["debt-crew"] : ["other"])) };
      }
      return { body: [pull(101, ["debt-crew"]), { ...pull(102, []), labels: undefined }] };
    });
    const c = createGithubClient({ token: "t", repo: "me/repo", fetchFn: f.fetchFn });
    const out = await c.listCrewPullRequests();
    expect(out.map((p) => p.number)).toEqual([1, 101]);
    expect(f.requests).toHaveLength(2);
  });
});
