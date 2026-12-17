# Brief 01: project scaffold and config loader

## Goal

Create the TypeScript project skeleton for Debt Crew and its config loader
(`src/config.ts`), with passing build, typecheck, lint and tests.

## Context

Debt Crew is a command-line program that runs overnight against a GitHub
fork. It reads SonarQube issues, has a coding agent fix them one at a time in
git worktrees, checks each fix with tests and SonarQube, and keeps a pull
request open only for fixes that pass. Agents run on Omega
(`@future-agi/omega-core`). Progress is stored in a SQLite ledger. This brief
only builds the skeleton and the config loader.

Facts you cannot infer:

- Node is `/usr/bin/node` (22.24). Use `/usr/bin/npm`. Do not use any other
  `node` on PATH; it is too old.
- ESM only (`"type": "module"`), TypeScript strict, `module`/`moduleResolution`
  `NodeNext`, `rootDir` `src`, `outDir` `dist`, target ES2023.
- The repo is public, MIT licensed, copyright 2026 Shashwat Pratap Singh.
- SonarQube Cloud will analyze this repo with the default "Sonar way" gate
  (80% coverage on new code). So every function you write needs tests.

## Scope: files to create

1. `package.json`
   - name `debt-crew`, private, `"type": "module"`, `engines.node` `>=22.18`.
   - dependencies: `@future-agi/omega-core`, `better-sqlite3`, `zod`.
     Never install anything from the `@omega/*` scope.
   - devDependencies: `typescript`, `vitest`, `@vitest/coverage-v8`,
     `eslint`, `@eslint/js`, `typescript-eslint`, `@types/better-sqlite3`,
     `@types/node`.
   - scripts: `build` (tsc), `typecheck` (tsc --noEmit), `lint` (eslint .),
     `test` (vitest run --coverage).
   - Install with `/usr/bin/npm install` so that `package-lock.json` pins the
     versions.
2. `tsconfig.json` as above. `vitest.config.ts`: tests in `test/**/*.test.ts`,
   coverage provider v8, reporters `text` and `lcov`, coverage over `src/**`.
3. `eslint.config.js`: flat config, `@eslint/js` recommended plus
   `typescript-eslint` recommended; ignore `dist/`, `coverage/`,
   `node_modules/`.
4. `.nvmrc` with `22.24.0`.
5. `.gitignore`: `.env`, `.nightshift/`, `node_modules/`, `dist/`,
   `coverage/`.
6. `LICENSE`: MIT text, as above.
7. `.env.example`: `GITHUB_TOKEN=`, `SONAR_TOKEN=`, `AWS_PROFILE=`,
   `DISCORD_WEBHOOK_URL=`, `DEBT_CREW_FAKES=` with a one-line comment each.
   No real values.
8. `.sonarcloud.properties`: `sonar.sources=src`, `sonar.tests=test`,
   `sonar.exclusions=runs/**,test/fakes/**`.
9. `README.md`: a short stub: name, one paragraph on what it does, "Status:
   under construction during the Night Shift hackathon". Nothing else yet.
10. `AGENTS.md`: durable rules for anyone changing this repo, using the rules
    in the "Project rules" section below.
11. `src/config.ts`: a zod schema and `loadConfig(path, env)` function.
    - Config file is JSON. Fields and defaults:
      - `workDir` (string, default `~/.debt-crew-work`, `~` expanded to
        `env.HOME`);
      - `target`: `repo` (`owner/name`), `defaultBranch` (default `main`),
        `installCmd`, `buildCmd`, `testCmd`, `lintCmd` (strings);
      - `sonar`: `org`, `targetProjectKey`, `pollSeconds` (30),
        `timeoutMinutes` (20);
      - `window`: `start` ("23:30"), `drainBy` ("06:25"), both `HH:MM`;
      - `tirion`: `bin` (absolute path, required), `profile`, `model`,
        `allowTools` (string[], default []), `denyTools` (string[], default
        []), `runsPerNight` (15), `timeoutSeconds` (900);
      - `limits`: `maxFiles` (3), `maxLines` (80), `maxIssuesPerItem` (5);
      - `filters`: `types` (default `["CODE_SMELL","BUG"]`), `severities`
        (default `["MINOR","MAJOR","CRITICAL"]`), `excludeGlobs` (string[]);
      - `models.agent` (default `bedrock:amazon.nova-lite-v1:0`);
      - `checks.useDocker` (default false).
    - Environment: `GITHUB_TOKEN`, `SONAR_TOKEN`, `AWS_PROFILE` are required,
      unless `DEBT_CREW_FAKES=1`, in which case none is required.
      `DISCORD_WEBHOOK_URL` is optional.
    - On any missing or invalid value, `loadConfig` throws a `ConfigError`
      whose message names every bad field. Export `ConfigError` and an exit
      code constant `EXIT_CONFIG = 78`.
    - `loadConfig` takes `env` as a parameter (do not read `process.env`
      inside it) so it is testable.
12. `debt-crew.config.example.json`: a valid example with placeholder values.
13. `test/config.test.ts`: defaults applied; `~` expansion; a missing required
    field and a missing token each give `ConfigError` naming them; fake mode
    needs no tokens; the example file loads.

## Project rules (put these in AGENTS.md)

- Use `/usr/bin/node` and `/usr/bin/npm`.
- TypeScript strict, ESM, small pure functions where possible, each with
  vitest tests. Keep coverage on new code at 80% or more.
- Never commit secrets, tokens or `.env`. Never weaken the SonarQube quality
  gate, `.sonarcloud.properties` exclusions, CI or lint rules to make a check
  pass. Fix the code instead.
- Never edit a test you did not write in the same task to make it pass.
- Do not add comments or text naming the tools or models used to write the
  code.
- The SQLite ledger is the only record of progress; steps must be safe to
  repeat.

## Must not

- Do not run `git commit`, `git push` or create any GitHub or SonarQube
  resource.
- Do not create files outside this repo.
- Do not add any dependency not listed above.

## Done when

All of these exit 0, run from the repo root:

    PATH=/usr/bin:$PATH npm run build
    PATH=/usr/bin:$PATH npm run typecheck
    PATH=/usr/bin:$PATH npm run lint
    PATH=/usr/bin:$PATH npm test

## If blocked

Stop and report what failed and why. Do not work around a failing check by
loosening config.
