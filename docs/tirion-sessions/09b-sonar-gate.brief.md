# Brief 09b: fix the 8 SonarQube issues that fail the crew repo's quality gate

## Goal

Fix the 8 SonarQube issues reported on the crew repo's pull request #2, so the
quality gate passes. Fix the code; do not suppress or hide issues.

## Context

- Read `AGENTS.md` first.
- The quality gate fails on "new security rating" (B, needs A). The issues:

  | Rule | Where | Message |
  | --- | --- | --- |
  | S8786 | `src/log-line.ts:22` | regular expression with super-linear backtracking |
  | S8786 | `src/crew/pure.ts:101` | same |
  | S8786 | `src/crew/pure.ts:104` | same |
  | S8786 | `src/clients/github.ts:42` | same |
  | S8786 | `src/clients/sonar.ts:64` | same |
  | S4036 | `src/clients/git.ts:41` | "PATH" must only contain fixed, unwriteable directories |
  | S4036 | `src/crew/shell.ts:22` | same |
  | S4036 | `src/night.ts:60` | same |

- S8786: patterns like `/\/+$/`, `/\s*\n\s*/g` and `/^\s*(\d+)\s+(.*)$/` can
  backtrack. Replace them with code that runs in linear time: a small loop or
  string methods (for example, trim trailing `/` with a `while` loop and
  `endsWith`; split `ps` lines on the first run of spaces by index), or an
  unambiguous pattern with no nested or adjacent repeated groups that can
  match the same text. Behaviour must stay the same.
- S4036: `execFile` is called with a bare program name (`git`, `sh`, `ps`), so
  the program is found through `PATH`. Use absolute paths instead, from one
  module `src/system-bins.ts`:
  `GIT_BIN = "/usr/bin/git"`, `SH_BIN = "/bin/sh"`, `PS_BIN = "/usr/bin/ps"`.
  All three exist on this machine. Do not read `PATH` to find them.

## Scope

Change only the files listed above, the new `src/system-bins.ts`, and tests.
Add a unit test for each replaced pattern with the edge cases it handled (for
example: no trailing slash, several trailing slashes, leading spaces in `ps`
output, a line with no arguments, multi-line text collapsed to one line).

## Must not

No `// NOSONAR`, no eslint-disable, no change to SonarQube settings,
`.sonarcloud.properties` or the quality gate. No new dependencies, no
`git commit`.

## Done when

    PATH=/usr/bin:$PATH npm run build
    PATH=/usr/bin:$PATH npm run typecheck
    PATH=/usr/bin:$PATH npm run lint
    PATH=/usr/bin:$PATH npm test

all exit 0, and `grep -rnE 'execFile\("(git|sh|ps)"' src` prints nothing.

Stop and report if blocked. Do not work around a failing check.
