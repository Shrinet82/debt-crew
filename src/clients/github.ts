import { trimTrailingSlashes } from "../text.js";
import { HttpError, requestJson, type FetchFn, type RequestOptions } from "./http.js";

export const CREW_LABEL = "debt-crew";

export interface PullRequestInfo {
  number: number;
  state: string;
  merged: boolean;
  labels: string[];
  head: string;
}

export interface GithubClientOptions {
  token: string;
  repo: string;
  baseUrl?: string;
  fetchFn?: FetchFn;
  http?: RequestOptions;
}

interface RawPull {
  number: number;
  state: string;
  merged_at?: string | null;
  labels?: { name: string }[];
  head: { ref: string };
}

const PER_PAGE = 100;

export function toPullRequestInfo(raw: RawPull): PullRequestInfo {
  return {
    number: raw.number,
    state: raw.state,
    merged: Boolean(raw.merged_at),
    labels: (raw.labels ?? []).map((l) => l.name),
    head: raw.head.ref,
  };
}

export function createGithubClient(options: GithubClientOptions) {
  const base = trimTrailingSlashes(options.baseUrl ?? "https://api.github.com");
  const fetchFn = options.fetchFn ?? fetch;
  const repo = options.repo;
  const owner = repo.split("/")[0];
  const http: RequestOptions = {
    ...options.http,
    secrets: [options.token, ...(options.http?.secrets ?? [])],
  };
  const headers = {
    Authorization: `Bearer ${options.token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "debt-crew",
  };

  function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const init: RequestInit =
      body === undefined
        ? { method, headers }
        : { method, headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body) };
    return requestJson<T>(fetchFn, `${base}${path}`, init, http);
  }

  return {
    async findPullRequestsByHead(branch: string): Promise<PullRequestInfo[]> {
      const head = encodeURIComponent(`${owner}:${branch}`);
      const raw = await call<RawPull[]>("GET", `/repos/${repo}/pulls?state=all&head=${head}`);
      return raw.map(toPullRequestInfo);
    },

    async openPullRequest(args: {
      head: string;
      base: string;
      title: string;
      body: string;
    }): Promise<{ number: number; url: string }> {
      const res = await call<{ number: number; html_url: string }>("POST", `/repos/${repo}/pulls`, {
        head: args.head,
        base: args.base,
        title: args.title,
        body: args.body,
        draft: false,
      });
      return { number: res.number, url: res.html_url };
    },

    async ensureLabels(number: number, labels: string[]): Promise<void> {
      await call("POST", `/repos/${repo}/issues/${number}/labels`, { labels });
    },

    async closePullRequest(number: number): Promise<void> {
      await call("PATCH", `/repos/${repo}/pulls/${number}`, { state: "closed" });
    },

    async deleteBranch(branch: string): Promise<void> {
      try {
        await call("DELETE", `/repos/${repo}/git/refs/heads/${branch}`);
      } catch (err) {
        if (err instanceof HttpError && (err.status === 404 || err.status === 422)) return;
        throw err;
      }
    },

    async listCrewPullRequests(): Promise<PullRequestInfo[]> {
      const out: PullRequestInfo[] = [];
      for (let page = 1; ; page++) {
        const raw = await call<RawPull[]>(
          "GET",
          `/repos/${repo}/pulls?state=all&per_page=${PER_PAGE}&page=${page}`,
        );
        out.push(...raw.map(toPullRequestInfo).filter((p) => p.labels.includes(CREW_LABEL)));
        if (raw.length < PER_PAGE) return out;
      }
    },
  };
}

export type GithubClient = ReturnType<typeof createGithubClient>;
