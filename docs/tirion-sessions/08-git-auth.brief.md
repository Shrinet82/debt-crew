# Brief 08: git uses the crew's GitHub token, and nothing else

## Goal

Make every git network call the crew makes (`clone`, `fetch`, `ls-remote`,
`push`) authenticate with `GITHUB_TOKEN` from the crew's environment, and
never with the machine user's own git credentials.

## Context

- Read `AGENTS.md` first. The git wrappers are in `src/clients/git.ts`
  (`run()` builds the environment; `cloneRepo`, `fetchOrigin`,
  `lsRemoteBranch`, `pushBranch`).
- This machine has a global credential helper for github.com (the `gh` CLI),
  which can reach every repository of the account. The crew must not use it:
  the crew's token is limited to the fork.
- The token must never appear in a command-line argument, a remote URL, a
  file on disk, the git config, a log line or an error message.

## Scope

1. In `src/clients/git.ts`, for network commands, pass these options before
   the subcommand:
   - `-c credential.helper=` (empty, which clears every inherited helper);
   - `-c credential.helper=!f() { test "$1" = get || exit 0; echo username=x-access-token; echo "password=$DEBT_CREW_GIT_TOKEN"; }; f`
   and set `DEBT_CREW_GIT_TOKEN` only in that child's environment, from the
   token passed in by the caller. Also set `GIT_TERMINAL_PROMPT=0` and
   `GIT_CONFIG_NOSYSTEM=1`. Local commands (worktree, reset, commit, diff)
   do not need the token.
2. Thread the token through: the network functions take a `token` option;
   `src/crew/prepare.ts` and `src/crew/steps.ts` pass `GITHUB_TOKEN` from
   the crew env.
3. Any error message from a git command must go through the existing
   `redact` from `src/clients/http.ts` with the token.
4. Tests (`test/git.test.ts`, no network): with a local bare remote served
   over the `file://` protocol the helper is not consulted, so instead test
   the pieces:
   - the argument list for a network command starts with the two `-c
     credential.helper` options, and no argument contains the token;
   - the child environment contains `DEBT_CREW_GIT_TOKEN` for network
     commands and not for local ones;
   - an error message containing the token comes back redacted;
   - existing git tests still pass.

## Must not

No new dependencies, no `git commit` in this repo, no change to
`pushBranch`'s refusal of non-`debt-crew/` branches.

## Done when

    PATH=/usr/bin:$PATH npm run build
    PATH=/usr/bin:$PATH npm run typecheck
    PATH=/usr/bin:$PATH npm run lint
    PATH=/usr/bin:$PATH npm test

all exit 0.
