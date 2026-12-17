# Brief 01b: finish the scaffold

## Goal

Make build, typecheck, lint and tests pass for the files you wrote in brief 01.

## Context

The dependencies are now installed and pinned in `package-lock.json`
(zod 4, TypeScript 6, vitest 5, eslint 10). You have no network; do not run
`npm install`.

## Scope

Fix only files you wrote in brief 01. Do not change `package.json`
dependencies or `package-lock.json`. Do not loosen lint, tsconfig strictness
or coverage settings to make a check pass.

## Done when

All exit 0 from the repo root:

    PATH=/usr/bin:$PATH npm run build
    PATH=/usr/bin:$PATH npm run typecheck
    PATH=/usr/bin:$PATH npm run lint
    PATH=/usr/bin:$PATH npm test

Report the coverage figure for `src/config.ts`.

## If blocked

Stop and report. No `git commit`.
