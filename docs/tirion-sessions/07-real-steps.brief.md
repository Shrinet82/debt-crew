# Brief 07: the real attempt steps, closeout, and a one-item run

## Goal

Replace the fake step functions with real ones, add the item closeout and the
nightly preparation, and add an entry point `dist/night.js` that, with
`--max-items 1`, takes one real SonarQube item through the whole pipeline:
scout → Tirion → local checks → push → pull request → SonarQube → verdict →
closeout.

## Context

- Read `AGENTS.md` and `docs/spikes.md` first.
- Build on what exists; read these before writing code:
  `src/crew/attempt.ts` (`AttemptDeps`, `StepContext`, `runAttempt`,
  `shouldSkipOnEntry`), `src/crew/step.ts` (`runStep`), `src/ledger/db.ts`,
  `src/agents/tirion-runner.ts` (`runTirion`), `src/clients/*.ts`,
  `src/verdict.ts`, `src/classify-tirion.ts`, `src/reasons.ts`,
  `src/scouts/debt.ts`, `src/agents/fixer-prompt.ts`, `src/config.ts`.
- Paths: the target clone is `<workDir>/target`, worktrees are
  `<workDir>/worktrees/<itemId>`, prompts and Tirion results go under
  `<repo>/.nightshift/prompts/` and `<repo>/.nightshift/results/`, the ledger
  is `<repo>/.nightshift/ledger.sqlite` (or `<repo>/.nightshift/demo/…`
  when `DEBT_CREW_FAKES=1`; fake mode itself is a later brief, just keep the
  data folder switch).
- The start commit is `base_sha` for attempt 1. (Attempt 2 is a later brief;
  only attempt 1 runs now.)

## Scope

1. `src/crew/prepare.ts`: nightly preparation, once per run id (guarded by a
   `deps_installed` event for this run id): clone the fork into
   `<workDir>/target` if missing, `git fetch origin`, `git reset --hard
   origin/<defaultBranch>`, run `installCmd`, record `base_sha` (store it in
   the event detail and return it).
2. `src/crew/steps.ts`: `createRealDeps(env)` returning `AttemptDeps`:
   - `claimed`: item `queued` → `claimed`; write a `handoff` event
     (dispatcher → fixer).
   - `worktree`: `worktreeAdd(target, worktree, startSha)` and symlink
     `<target>/node_modules` into the worktree if missing.
   - `fixed`: if `findTrailerCommit` finds this attempt's commit at HEAD,
     return it. Otherwise `resetHard`, `cleanKeepNodeModules`, write the
     prompt (with `buildFixerPrompt`, a ±15-line numbered excerpt of the
     file, and the rule name from SonarQube if available, else the key),
     increment `fixer_state.runs_used`, run Tirion, then apply
     `classifyTirion` (`hasDiff` from `git status --porcelain`). On
     `continue`: `commitAll` with message `fix(<file>): <rule> (debt-crew)`
     and the two trailers, result `{ ok: true, sha }`. On `retry_once`: wait
     2 minutes (injectable), run once more, and treat a second 75 as
     `TIRION_FAILED`. On `end`: `{ ok: false, reasonCode }`. On
     `misconfigured`: throw a `FixerMisconfiguredError`. Record a
     `model_usage` event from Tirion's `usage`, and a `handoff` event (fixer
     → gatekeeper) when `ok`.
   - `local_checks`: host mode only. Run `buildCmd`, `testCmd`, `lintCmd`
     one after another with `sh -c` in the worktree, environment exactly
     `{ PATH: <dir of process.execPath>:/usr/bin:/bin, HOME: '/tmp' }`, stop
     at the first failure. Keep exit codes and the last 3,000 characters of
     output. Then `diffStat(worktree, base_sha)`; out-of-scope files are any
     changed file other than the item's file and `*.test.*` files in the
     same folder. `ok` is false when any check failed or a limit is broken.
   - `pushed`: `lsRemoteBranch`. Equal to HEAD → done. Missing, or an
     ancestor of HEAD → `pushBranch('debt-crew/<itemId>')`. Otherwise
     `{ ok: false, reasonCode: 'BRANCH_DIVERGED' }`.
   - `pr_opened`: `findPullRequestsByHead`; reuse an existing one, else open
     a ready PR into `defaultBranch` with a fixed body template (rule, file,
     issue lines, Tirion's `final_text` cut to 200 characters, and "Opened
     by Debt Crew. Kept only if build, tests, lint and SonarQube pass.").
     Always `ensureLabels(['debt-crew'])`. Result `{ number }`.
   - `sonar_checked`: poll `pullRequestAnalysis` every `pollSeconds` until
     `commitSha` equals the pushed sha, or the deadline passes (20 minutes
     after the step's `first_started_utc`; injectable clock and sleep).
     Then read `pullRequestGate`, `pullRequestNewIssues`; count target
     issues present as PR issues with the same rule and file and a line
     within 3 of an original issue line. On deadline: null fields.
   - `verdict`: build `Checks` from the stored results of steps 3-7 and call
     `decideVerdict`; for a failed `fixed` or `local_checks`, use that
     step's reason code directly. Return `{ verdict, reasonCode }` (the
     existing `verdict` step writes the outcome row; check how it reads its
     result and match it).
3. `src/crew/closeout.ts`: `closeout(itemId)`, run through `runStep` with
   key `(itemId, 0, 'closeout')`. If the last outcome is not KEEP: add
   label `debt-crew-rejected`, close the PR, delete the branch (each only if
   it exists and is not already in that state). Always remove the worktree.
   Set `items.status` to `kept` or `rejected`.
4. `src/night.ts` (entry, compiled to `dist/night.js`): flags `--config`
   (default `debt-crew.config.json`), `--run-id`, `--max-items`. Steps:
   load config (on `ConfigError`: print it and exit 78); open the ledger;
   create the run row (kind from the run id prefix); write
   `process_started`; start-up repair (`interruptRunning`, then kill any
   `tirion` process whose arguments contain `<workDir>/worktrees/`, then
   write "picked up again at step N of 8" events); preparation; scout
   (`searchIssues` → `planItems` with known ids from the ledger) and insert
   new items as `queued`; then, until `--max-items` distinct items of this
   run have reached closeout, take the in-flight item or the next queued
   one, run attempt 1 and its closeout. Write `process_exited` before every
   exit (0 normally, 78 on config errors). Only the clients need tokens.
5. `debt-crew.config.example.json`: fill in the highlight.js values from
   `docs/spikes.md` (repo, commands, project key, `excludeGlobs`).
6. Tests (no network; fake Sonar and GitHub client objects, real git with a
   local bare remote, `test/fakes/fake-tirion.sh` that edits a file):
   - one item end to end with all fakes → KEEP, PR labelled, worktree gone;
   - a failing test command → REJECT `TEST_FAIL`, nothing pushed, closeout
     labels nothing (no PR);
   - Sonar reports a new issue → REJECT, PR closed and labelled rejected,
     branch deleted;
   - `pushed` with a diverged remote → `BRANCH_DIVERGED`;
   - `sonar_checked` deadline → `SONAR_TIMEOUT`;
   - target issue still present within 3 lines → `TARGET_ISSUE_PRESENT`;
   - running `fixed` again after a commit does not call Tirion again.

## Must not

- Never call a merge API, never push to the default branch, never force push.
- No new dependencies, no `git commit` in this repo.

## Done when

    PATH=/usr/bin:$PATH npm run build
    PATH=/usr/bin:$PATH npm run typecheck
    PATH=/usr/bin:$PATH npm run lint
    PATH=/usr/bin:$PATH npm test

all exit 0. Report coverage for the new files and anything you assumed.

## If blocked

Stop and report.
