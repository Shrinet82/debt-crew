# Day 1 checks (Dec 17, 2026)

Results of the checks the design runs before building the skeleton. Times are
IST.

## Setup

- Tirion `0.5.0.983+a793bae22837`. The installer is not run again this week.
- Node `/usr/bin/node` 22.24.0, npm 10.9.9.
- SonarQube Cloud organization `shrinet82` (Free plan). The SonarQube Cloud
  GitHub app is installed only on the repositories it needs.
- Projects: `Shrinet82_debt-crew` (this repo) and `Shrinet82_highlight.js`
  (the target fork). Both use automatic analysis and the default "Sonar way"
  quality gate.

## Check: target

**Decision: the target is a fork of
[highlightjs/highlight.js](https://github.com/highlightjs/highlight.js)**, at
[Shrinet82/highlight.js](https://github.com/Shrinet82/highlight.js).

Candidates that passed the hard filters (default branch `main`, permissive
license, npm lockfile, not a workspace):

| Repo | Estimate (sonarjs rules, local) | SonarQube Cloud | Eligible items | Build + tests + lint |
| --- | --- | --- | --- | --- |
| highlight.js | 428 issues / 118 files | 202 open issues | 82 | about 15 s, 1841 tests |
| cheerio | 106 / 17 | 35 open issues | 0 | about 80 s, 909 tests |
| yargs | 33 / 11 | not imported | - | about 30 s, 848 tests |
| jsdom | 309 / 93 | not imported | - | test suite too heavy |
| undici | 238 / 54 | not imported | - | tests over 3 minutes |

"Eligible items" applies the scout filter: types `CODE_SMELL` and `BUG`;
severities `MINOR`, `MAJOR`, `CRITICAL`; no files under `test/`, `tools/`,
`demo/`; one item per rule and file.

Highlight.js notes:

- License is BSD-3-Clause, which is permissive. The design's "MIT or Apache"
  criterion is widened to permissive OSI licenses.
- 77 of the 82 items are `javascript:S8786` (regular expressions with
  super-linear backtracking) in language grammars. These are harder fixes,
  and the 1841 markup tests check them strictly. Expect honest rejections.
- Commands for the config: `installCmd` `npm ci --ignore-scripts`, `buildCmd`
  `npm run build`, `testCmd` `npm test`, `lintCmd` `npm run lint && npm run
  lint-languages`.
- The node build (`tools/build.js -t node`) does not call git. Only the
  browser build does, and the crew does not run it.
- `excludeGlobs` for the scout: `test/**`, `tools/**`, `demo/**`, `docs/**`,
  `.github/**`, `types/**`.

End-to-end run of one item, by hand, in host mode:

1. `git worktree add --detach ~/.debt-crew-work/worktrees/check-1` from
   `main` (b7986047), with the base `node_modules` symlinked in.
2. Tirion fixed `javascript:S6861` in `src/languages/lib/java.js` (brief and
   result: `docs/tirion-sessions/02-target-check.*`). Strict mode:
   `--access workspace --prompt-permission-mode fail-on-ask`. 2 tool calls,
   0 asks, exit 0, 1 changed line.
3. Build, 1841 tests and both lints passed in the worktree.
4. Committed with the `Debt-Crew-Item` and `Debt-Crew-Attempt` trailers,
   pushed to `debt-crew/check-1`, opened ready pull request
   [#1](https://github.com/Shrinet82/highlight.js/pull/1) into the fork's
   `main`, labelled `debt-crew`.
5. **SonarQube analyzed the pull request 48 seconds after it opened.** Quality
   gate OK, 0 new issues.

So the step 7 deadline of 20 minutes has a wide margin.

SonarQube Web API endpoints (all work without a token for public projects;
the crew sends its token anyway):

| Need | Endpoint |
| --- | --- |
| Scout: open issues | `api/issues/search?componentKeys=<key>&issueStatuses=OPEN,CONFIRMED&types=CODE_SMELL,BUG&severities=MINOR,MAJOR,CRITICAL&ps=500` |
| Analyzed commit for a PR | `api/project_pull_requests/list?project=<key>` → `pullRequests[].commit.sha`, `analysisDate`, `status.qualityGateStatus` |
| Gate status for a PR | `api/qualitygates/project_status?projectKey=<key>&pullRequest=<n>` |
| New issues on a PR | `api/issues/search?componentKeys=<key>&pullRequest=<n>&resolved=false` |
| Open-issue count on `main` | `api/issues/search?componentKeys=<key>&issueStatuses=OPEN,CONFIRMED&ps=1` → `total` |

The type and severity filters work (checked through `facets`).

**"Issue gone" on a pull request:** the pull-request analysis lists only
issues on new or changed code. If the fix changes the flagged line, the issue
no longer appears, but this does not prove an issue on an unchanged line is
gone. Decision: apply the design's fallback. Step 4 runs
`eslint-plugin-sonarjs` for the targeted rule where the plugin has it, and
the report says "issues targeted by kept PRs", not "issues fixed".

Pull request #1 stays open as a person-reviewed example. It is closed before
Night A so that it does not enter the crew's ledger import.

## Check: a1 (Tirion through `CommandSubagentRunner`)

**Passed.** Code from brief 03 (`src/agents/tirion-runner.ts`,
`src/cli/tirion-once.ts`); live run by hand with the Claude plan profile:

- `node dist/cli/tirion-once.js` ran real Tirion through Omega's
  `CommandSubagentRunner` (local sandbox, `inheritEnv: false`) on
  `javascript:S905` in `src/languages/pgsql.js`.
- The call lasted as long as Tirion (45.5 s) and returned its exit code:
  `{"exitCode":0,"status":"completed","classification":"success"}`.
- `--cd <abs worktree>` appears in Tirion's process arguments, and Tirion
  runs as its own process-group leader. So start-up repair can find a
  leftover Tirion by its worktree path. No wrapper script is needed.
- Tirion's environment: `HOME`, `PATH`, plus `TMP`, `TMPDIR`, `TEMP` and
  `_OMEGA_SBX_REAP_ID`, which Omega's local sandbox always adds. No caller
  variable (tokens) reaches Tirion; a test checks this.
- `exit_classification` values seen so far: `success`, `failure` (provider
  not signed in), `permission_fail` (an ask under `fail-on-ask`).
- The fix itself was sound: it deleted a dead string expression and kept
  behaviour.

The `proc.ts` fallback is not needed.

## Check: gate (this repo)

Not run yet. This document's pull request is the first one the crew repo's
gate sees.

## Live end-to-end runs (Dec 17)

- `test-b2`: item d1f20f0a0f (S2871, freedesktop.js) went from scout to KEEP in 2.5 min. Fork PR #2, gate OK, 0 new issues.
- `test-b3`: item a8143be0b3 (S2871, css-shared.js) KEEP. Fork PR #3.
- `test-b3b` (pull the plug): item 4bf6795793 (S6861, java.js). `kill -9` at 07:45:26 UTC while `sonar_checked` was running. On restart with the same run id, the ledger logged `resumed` ("step 7 of 8") and 6 `skipped_done`. Then only `sonar_checked`, `verdict` and `closeout` ran. Result: KEEP, still one PR (#4), no step done twice. `interrupted_count` stayed 0 because test runs don't count toward the night circuit breaker; that is the intended behaviour.
