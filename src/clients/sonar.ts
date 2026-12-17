import { trimTrailingSlashes } from "../text.js";
import { requestJson, type FetchFn, type RequestOptions } from "./http.js";

export interface SonarIssue {
  key: string;
  rule: string;
  severity: string;
  type: string;
  component: string;
  file: string;
  line: number | null;
  message: string;
}

export interface PullRequestAnalysis {
  commitSha: string;
  analysisDate: string;
  gateStatus: string;
}

export interface SonarClientOptions {
  token: string;
  baseUrl?: string;
  fetchFn?: FetchFn;
  http?: RequestOptions;
}

interface RawIssue {
  key: string;
  rule: string;
  severity: string;
  type: string;
  component: string;
  line?: number;
  message: string;
}

interface IssuesPage {
  issues: RawIssue[];
  paging?: { pageIndex: number; pageSize: number; total: number };
}

const PAGE_SIZE = 500;
const OPEN_STATUSES = "OPEN,CONFIRMED";

export function fileOfComponent(component: string): string {
  const i = component.indexOf(":");
  return i < 0 ? component : component.slice(i + 1);
}

export function toSonarIssue(raw: RawIssue): SonarIssue {
  return {
    key: raw.key,
    rule: raw.rule,
    severity: raw.severity,
    type: raw.type,
    component: raw.component,
    file: fileOfComponent(raw.component),
    line: raw.line ?? null,
    message: raw.message,
  };
}

export function createSonarClient(options: SonarClientOptions) {
  const base = trimTrailingSlashes(options.baseUrl ?? "https://sonarcloud.io");
  const fetchFn = options.fetchFn ?? fetch;
  const http: RequestOptions = {
    ...options.http,
    secrets: [options.token, ...(options.http?.secrets ?? [])],
  };

  function get<T>(path: string, params: Record<string, string | number>): Promise<T> {
    const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
    return requestJson<T>(
      fetchFn,
      `${base}/${path}?${qs.toString()}`,
      { method: "GET", headers: { Authorization: `Bearer ${options.token}` } },
      http,
    );
  }

  async function allIssues(params: Record<string, string | number>): Promise<SonarIssue[]> {
    const out: SonarIssue[] = [];
    for (let p = 1; ; p++) {
      const page = await get<IssuesPage>("api/issues/search", { ...params, ps: PAGE_SIZE, p });
      out.push(...page.issues.map(toSonarIssue));
      const total = page.paging?.total ?? out.length;
      if (page.issues.length === 0 || out.length >= total) return out;
    }
  }

  return {
    searchIssues(args: { projectKey: string; types: string[]; severities: string[] }): Promise<SonarIssue[]> {
      return allIssues({
        componentKeys: args.projectKey,
        types: args.types.join(","),
        severities: args.severities.join(","),
        issueStatuses: OPEN_STATUSES,
      });
    },

    async pullRequestAnalysis(projectKey: string, prNumber: number): Promise<PullRequestAnalysis | null> {
      const res = await get<{
        pullRequests?: {
          key: string;
          commit?: { sha?: string };
          analysisDate?: string;
          status?: { qualityGateStatus?: string };
        }[];
      }>("api/project_pull_requests/list", { project: projectKey });
      const pr = res.pullRequests?.find((x) => x.key === String(prNumber));
      if (!pr) return null;
      return {
        commitSha: pr.commit?.sha ?? "",
        analysisDate: pr.analysisDate ?? "",
        gateStatus: pr.status?.qualityGateStatus ?? "NONE",
      };
    },

    async pullRequestGate(projectKey: string, prNumber: number): Promise<string> {
      const res = await get<{ projectStatus: { status: string } }>("api/qualitygates/project_status", {
        projectKey,
        pullRequest: prNumber,
      });
      return res.projectStatus.status;
    },

    pullRequestNewIssues(projectKey: string, prNumber: number): Promise<SonarIssue[]> {
      return allIssues({ componentKeys: projectKey, pullRequest: prNumber, resolved: "false" });
    },

    async openIssueCount(projectKey: string): Promise<number> {
      const res = await get<IssuesPage>("api/issues/search", {
        componentKeys: projectKey,
        issueStatuses: OPEN_STATUSES,
        ps: 1,
      });
      return res.paging?.total ?? 0;
    },
  };
}

export type SonarClient = ReturnType<typeof createSonarClient>;
