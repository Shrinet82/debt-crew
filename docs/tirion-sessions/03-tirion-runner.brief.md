# Brief 03: launch Tirion through Omega's CommandSubagentRunner

## Goal

Add the fixer's Tirion launcher: build Tirion's argument list from config and
run it through Omega's `CommandSubagentRunner`, returning the exit code, the
elapsed time and the parsed result JSON. Test it with a fake Tirion.

## Context

- Read `AGENTS.md` first and follow it.
- Omega is `@future-agi/omega-core` 1.4.2 (installed). The APIs you need are
  declared in `node_modules/@future-agi/omega-core/dist/subagents.d.ts`:
  `createShellSubagentProfile({ command, args, cwd, env, timeoutMs, ... })`
  and `class CommandSubagentRunner`. Read the declarations (and the `.js`
  next to them if needed) to learn how to run a profile and read its exit
  code. Do not guess the API.
- Config is `src/config.ts` (`tirion.bin`, `profile`, `model`, `allowTools`,
  `denyTools`, `timeoutSeconds`).
- The real command line the crew runs is:

      <tirion.bin> --cd <abs worktree> --access workspace
        --build-provider-profile <tirion.profile> --build-base-model <tirion.model>
        --prompt-permission-mode fail-on-ask
        [--allow-tool <t>]... [--deny-tool <t>]...
        --max-model-requests 40 --timeout <tirion.timeoutSeconds>
        --format result-json --result-file <abs result file>
        --prompt @<abs prompt file>

  One `--allow-tool` / `--deny-tool` flag per entry; none when the list is
  empty.
- Tirion's environment must contain only `HOME` and `PATH` (taken from the
  caller's env). Nothing else is passed through, so no token leaks to it.
- Tirion exits 0 (completed), 1 (failed), 2/3 (bad command), 75 (provider
  connection lost), 130/143 (signal). Its result file is JSON with fields
  including `outcome.status`, `exit_code`, `exit_classification`,
  `final_text`, `usage`. The file may be missing if Tirion crashed.

## Scope: files to create

1. `src/agents/tirion-runner.ts`
   - `buildTirionArgs(tirion, { worktree, resultFile, promptFile }): string[]`
     (pure). Reject relative paths with an error.
   - `runTirion(opts): Promise<TirionRun>` where `TirionRun` is
     `{ exitCode: number | null; signal: string | null; elapsedMs: number;
     result: TirionResult | null }`. It builds the profile with
     `createShellSubagentProfile`, runs it with `CommandSubagentRunner`, waits
     for Tirion to finish, then reads and parses the result file (null when
     missing or invalid). `cwd` is the worktree. `timeoutMs` is
     `(timeoutSeconds + 60) * 1000`, a backstop above Tirion's own timeout.
   - Allow the runner to be injected for tests if that is simpler, but the
     default must use `CommandSubagentRunner`.
2. `src/cli/tirion-once.ts`: a small command
   `node dist/cli/tirion-once.js --config <file> --worktree <dir> --prompt <file> --result <file>`
   that loads config with `loadConfig(path, process.env)`, calls `runTirion`
   and prints one JSON line `{exitCode, signal, elapsedMs, status,
   classification}`. Exit with Tirion's exit code (1 if null). It is used for
   the a1 check by hand. Keep the argument parsing tiny (no new dependency;
   `node:util` `parseArgs` is fine).
3. `test/fakes/fake-tirion.sh` (executable, POSIX sh): parses `--result-file
   <path>`; sleeps `$FAKE_TIRION_SLEEP` seconds (default 0); unless
   `$FAKE_TIRION_NO_RESULT` is set, writes a small result JSON (status from
   `$FAKE_TIRION_STATUS`, default `completed`); writes its own arguments to
   `<result-file>.args`; exits `$FAKE_TIRION_EXIT` (default 0). Note: these
   `FAKE_*` variables must reach the fake, so tests pass them through the
   env that `runTirion` builds. Add an `extraEnv` option to `runTirion` for
   this, used only by tests.
4. `test/tirion-runner.test.ts`:
   - `buildTirionArgs` gives exactly the line above (one test with tool
     lists, one without), and rejects relative paths;
   - with the fake: exit codes 0, 1 and 75 come back unchanged;
   - the call lasts at least as long as the fake sleeps (1 second);
   - the result JSON is parsed; a missing result gives `result: null`;
   - the fake received only `HOME`, `PATH` and the `extraEnv` keys (have the
     fake also dump `env` names to `<result-file>.env` for this test);
   - use temporary directories, cleaned up after.

## Must not

- No new dependencies. No `git commit`. Do not touch `src/config.ts` except
  to export a type you need.

## Done when

All exit 0 from the repo root:

    PATH=/usr/bin:$PATH npm run build
    PATH=/usr/bin:$PATH npm run typecheck
    PATH=/usr/bin:$PATH npm run lint
    PATH=/usr/bin:$PATH npm test

Report coverage for `src/agents/tirion-runner.ts`, and how
`CommandSubagentRunner` reports the exit code (one sentence).

## If blocked

If `CommandSubagentRunner` cannot run a command to completion and return its
exit code, stop and report exactly what it does instead. Do not swap in
`child_process` without saying so.
