# Brief 41: the setup wizard works on repos that are not `main` + npm

## Problem (seen in a real run)
`npm run setup -- --yes --repo Shrinet82/moment ...` fails at step 5: `git reset --hard origin/main failed`. That repo's default branch is `develop` and it uses pnpm. `--yes` has no flag for either, and the defaults are `main` and `npm ci --ignore-scripts`.

## Fix
1. **Default branch:** read it from the GitHub API (`default_branch` of the target repo; the wizard already calls that endpoint when it checks the token). Use it as the default for the question and for `--yes`. A saved config for the same repo wins; `--branch <name>` wins over both. If the lookup fails, keep `main`.
2. **Commands:** detect the package manager from the target repo's root files through the GitHub contents API: `pnpm-lock.yaml` → `pnpm install --frozen-lockfile --ignore-scripts`; `yarn.lock` → `yarn install --frozen-lockfile --ignore-scripts`; otherwise `npm ci --ignore-scripts`. Read `package.json` scripts there: `buildCmd`, `testCmd`, `lintCmd` default to `npm run build`, `npm test`, `npm run lint`, and a missing `build` or `lint` script gives a clear ✗ in the questions step naming the missing script, not a failure later. The values stored in an existing config for the same repo win. Flags `--install-cmd`, `--build-cmd`, `--test-cmd`, `--lint-cmd` win over everything.
3. When the saved config is for a different repo, its branch and commands are not reused.
4. `corepack`: if pnpm or yarn is needed and not on PATH, the machine check says so with the hint `sudo corepack enable`.
5. Show what was detected: "detected: branch develop, pnpm".
6. The final box and the summary keep their text.

## Scope
`src/setup/*`, `src/cli/debt-crew.ts`, README Quick start (one line on the new flags at most), new tests. All HTTP goes through the injected fetch. Do not edit existing tests; stop and report if one blocks you. No new dependencies. No NOSONAR.

## Tests
Detection for pnpm, yarn and npm; default branch from the API and the fallback; flags win; saved config for the same repo wins and for another repo does not; missing build script; `--yes` end to end with a `develop` + pnpm repo writes the right config.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass. Run the full suite once, at the end.
