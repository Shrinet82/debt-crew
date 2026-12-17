# Brief 05: SonarQube, GitHub and git clients

## Goal

Add the three clients the crew uses to talk to SonarQube Cloud, GitHub and
git, each with tests that need no network.

## Context

- Read `AGENTS.md` and `docs/spikes.md` (section "Check: target": the
  SonarQube endpoints there are verified) first.
- Node 22 has global `fetch`. No new dependencies.
- SonarQube base URL `https://sonarcloud.io`, header
  `Authorization: Bearer <SONAR_TOKEN>`.
- GitHub base URL `https://api.github.com`, headers
  `Authorization: Bearer <GITHUB_TOKEN>`, `Accept: application/vnd.github+json`,
  `X-GitHub-Api-Version: 2022-11-28`, `User-Agent: debt-crew`.
- The crew works on a fork. It must **never** call a merge endpoint and
  never push to `main`. Do not write any function that could.

## Scope: files to create

1. `src/clients/http.ts`: `requestJson(fetchFn, url, init, opts)` with
   back-off on HTTP 429 and 5xx and on network errors: wait
   `5 s × 2^n`, at most 5 minutes per wait and 30 minutes in total, and never
   past `opts.deadline` (a `Date`, optional). The `sleep` function and
   `now()` are injectable for tests. On 401, 403 or 404, throw an
   `HttpError` with the status at once (no retry). When retries run out,
   throw `HttpError` with `exhausted: true`. Redact tokens in error messages.
2. `src/clients/sonar.ts`: `createSonarClient({ token, fetchFn?, … })` with:
   - `searchIssues({ projectKey, types, severities })`: all open issues,
     paging through `api/issues/search` with `issueStatuses=OPEN,CONFIRMED`
     and `ps=500` until done. Return `{ key, rule, severity, type,
     component, file, line, message }` (`file` is the path after `:` in
     `component`).
   - `pullRequestAnalysis(projectKey, prNumber)`: from
     `api/project_pull_requests/list`, the entry for this PR:
     `{ commitSha, analysisDate, gateStatus }` or null.
   - `pullRequestGate(projectKey, prNumber)`: `status` from
     `api/qualitygates/project_status`.
   - `pullRequestNewIssues(projectKey, prNumber)`: open issues from
     `api/issues/search` with `pullRequest=<n>&resolved=false`.
   - `openIssueCount(projectKey)`: `total` with `ps=1`.
3. `src/clients/github.ts`: `createGithubClient({ token, repo, fetchFn? })`
   (`repo` is `owner/name`) with:
   - `findPullRequestsByHead(branch)`: `GET /repos/{repo}/pulls?state=all&head=<owner>:<branch>`;
   - `openPullRequest({ head, base, title, body })`: ready (not draft);
   - `ensureLabels(number, labels)`: `POST /repos/{repo}/issues/{n}/labels`
     with JSON body `{ "labels": [...] }`;
   - `closePullRequest(number)`: `PATCH` with `state: closed`;
   - `deleteBranch(branch)`: `DELETE /repos/{repo}/git/refs/heads/<branch>`;
     a 404 or 422 means already gone and is not an error;
   - `listCrewPullRequests()`: all PRs with label `debt-crew`, any state,
     paged; return `{ number, state, merged, labels, head }`.
4. `src/clients/git.ts`: thin wrappers over `git` run with
   `execFile` (never a shell string): `worktreeAdd(repoDir, path, sha)`
   (`--detach`; a no-op if the path is already a worktree at any commit),
   `worktreeRemove(repoDir, path)` (`--force`, then `prune`; a no-op if
   missing), `resetHard(dir, sha)`, `cleanKeepNodeModules(dir)`
   (`clean -fdx -e node_modules`), `headSha(dir)`,
   `findTrailerCommit(dir, itemId, attempt)` (sha of HEAD if its message has
   both trailers, else null), `commitAll(dir, message, trailers)`,
   `diffStat(dir, fromSha)` (`{ files: string[], linesChanged }` from
   `--numstat`), `lsRemoteBranch(dir, branch)` (sha or null),
   `isAncestor(dir, a, b)`, `pushBranch(dir, branch)` (refuses any branch
   not starting with `debt-crew/`; pushes `HEAD:refs/heads/<branch>`, no
   force). Set `GIT_TERMINAL_PROMPT=0`.
5. Tests, all without network:
   - `test/http.test.ts`: back-off timings with a fake clock, the 5-minute
     and 30-minute caps, the deadline cap, no retry on 401/404, redaction.
   - `test/sonar.test.ts` and `test/github.test.ts`: a fake `fetchFn` that
     records requests and returns canned JSON. Check URLs, headers, paging
     and parsing.
   - `test/git.test.ts`: real `git` in temp folders, with a local bare repo
     as `origin`. Cover worktree add (twice), reset and clean, commit with
     trailers and `findTrailerCommit`, `diffStat`, `lsRemoteBranch`,
     `isAncestor`, `pushBranch` (and that it refuses `main`), remove.

## Must not

- No new dependencies, no real network calls in tests, no `git commit` in
  this repo, no merge function anywhere.

## Done when

    PATH=/usr/bin:$PATH npm run build
    PATH=/usr/bin:$PATH npm run typecheck
    PATH=/usr/bin:$PATH npm run lint
    PATH=/usr/bin:$PATH npm test

all exit 0. Report coverage for the four new files.

## If blocked

Stop and report.
