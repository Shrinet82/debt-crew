import { describe, expect, it } from "vitest";
import { createSonarClient, fileOfComponent } from "../src/clients/sonar.js";

function fake(handler: (url: URL) => unknown) {
  const requests: { url: URL; headers: Record<string, string> }[] = [];
  const fetchFn = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    requests.push({ url, headers: init?.headers as Record<string, string> });
    return new Response(JSON.stringify(handler(url)), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchFn, requests };
}

const raw = (n: number) => ({
  key: `K${n}`,
  rule: "js:S1",
  severity: "MAJOR",
  type: "CODE_SMELL",
  component: "proj:src/a.js",
  line: n,
  message: "m",
});

describe("sonar client", () => {
  it("pages through searchIssues", async () => {
    const f = fake((u) => {
      const p = Number(u.searchParams.get("p"));
      return {
        issues: p === 1 ? [raw(1), raw(2)] : [raw(3)],
        paging: { pageIndex: p, pageSize: 2, total: 3 },
      };
    });
    const c = createSonarClient({ token: "tok", fetchFn: f.fetchFn });
    const issues = await c.searchIssues({
      projectKey: "proj",
      types: ["CODE_SMELL", "BUG"],
      severities: ["MAJOR", "MINOR"],
    });
    expect(issues.map((i) => i.key)).toEqual(["K1", "K2", "K3"]);
    expect(issues[0]).toMatchObject({ file: "src/a.js", line: 1, component: "proj:src/a.js" });
    expect(f.requests).toHaveLength(2);
    const u = f.requests[0].url;
    expect(u.origin + u.pathname).toBe("https://sonarcloud.io/api/issues/search");
    expect(u.searchParams.get("issueStatuses")).toBe("OPEN,CONFIRMED");
    expect(u.searchParams.get("ps")).toBe("500");
    expect(u.searchParams.get("types")).toBe("CODE_SMELL,BUG");
    expect(u.searchParams.get("severities")).toBe("MAJOR,MINOR");
    expect(u.searchParams.get("componentKeys")).toBe("proj");
    expect(f.requests[0].headers.Authorization).toBe("Bearer tok");
  });

  it("stops on an empty page and tolerates missing line", async () => {
    const f = fake(() => ({ issues: [] }));
    const c = createSonarClient({ token: "t", fetchFn: f.fetchFn });
    expect(await c.searchIssues({ projectKey: "p", types: [], severities: [] })).toEqual([]);
    const g = fake(() => ({ issues: [{ ...raw(1), line: undefined }] }));
    const c2 = createSonarClient({ token: "t", fetchFn: g.fetchFn });
    expect((await c2.pullRequestNewIssues("p", 1))[0].line).toBeNull();
  });

  it("finds the pull request analysis", async () => {
    const f = fake(() => ({
      pullRequests: [
        { key: "6", commit: { sha: "no" } },
        {
          key: "7",
          commit: { sha: "abc" },
          analysisDate: "2026-01-01T00:00:00+0000",
          status: { qualityGateStatus: "OK" },
        },
      ],
    }));
    const c = createSonarClient({ token: "t", fetchFn: f.fetchFn });
    expect(await c.pullRequestAnalysis("proj", 7)).toEqual({
      commitSha: "abc",
      analysisDate: "2026-01-01T00:00:00+0000",
      gateStatus: "OK",
    });
    expect(await c.pullRequestAnalysis("proj", 8)).toBeNull();
    expect(f.requests[0].url.pathname).toBe("/api/project_pull_requests/list");
    expect(f.requests[0].url.searchParams.get("project")).toBe("proj");
  });

  it("defaults missing analysis fields", async () => {
    const f = fake(() => ({ pullRequests: [{ key: "1" }] }));
    const c = createSonarClient({ token: "t", fetchFn: f.fetchFn });
    expect(await c.pullRequestAnalysis("p", 1)).toEqual({ commitSha: "", analysisDate: "", gateStatus: "NONE" });
    const g = fake(() => ({}));
    expect(await createSonarClient({ token: "t", fetchFn: g.fetchFn }).pullRequestAnalysis("p", 1)).toBeNull();
  });

  it("reads the gate status", async () => {
    const f = fake(() => ({ projectStatus: { status: "ERROR" } }));
    const c = createSonarClient({ token: "t", fetchFn: f.fetchFn });
    expect(await c.pullRequestGate("proj", 3)).toBe("ERROR");
    const u = f.requests[0].url;
    expect(u.pathname).toBe("/api/qualitygates/project_status");
    expect(u.searchParams.get("projectKey")).toBe("proj");
    expect(u.searchParams.get("pullRequest")).toBe("3");
  });

  it("lists new pull request issues", async () => {
    const f = fake(() => ({ issues: [raw(1)], paging: { pageIndex: 1, pageSize: 500, total: 1 } }));
    const c = createSonarClient({ token: "t", fetchFn: f.fetchFn });
    expect(await c.pullRequestNewIssues("proj", 4)).toHaveLength(1);
    const u = f.requests[0].url;
    expect(u.searchParams.get("pullRequest")).toBe("4");
    expect(u.searchParams.get("resolved")).toBe("false");
  });

  it("counts open issues", async () => {
    const f = fake(() => ({ issues: [], paging: { total: 42 } }));
    const c = createSonarClient({ token: "t", baseUrl: "https://example.test/", fetchFn: f.fetchFn });
    expect(await c.openIssueCount("proj")).toBe(42);
    expect(f.requests[0].url.origin).toBe("https://example.test");
    expect(f.requests[0].url.searchParams.get("ps")).toBe("1");
    const g = fake(() => ({ issues: [] }));
    expect(await createSonarClient({ token: "t", fetchFn: g.fetchFn }).openIssueCount("p")).toBe(0);
  });

  it("extracts files from components", () => {
    expect(fileOfComponent("a:b/c.js")).toBe("b/c.js");
    expect(fileOfComponent("plain")).toBe("plain");
  });
});
