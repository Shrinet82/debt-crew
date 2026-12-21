# Brief 30d: two fixes from a real end-to-end wizard run

## Context
`setup --yes` was run end to end in a fresh clone on the VM. All 8 steps passed (live GitHub, Sonar and Bedrock checks, the real target clone, a dry run of 2 items). Two problems were found.

## 1. `npx debt-crew setup` does not work in a fresh clone
- After `git clone` and `npm ci`, `npx debt-crew setup` fails with `sh: 1: debt-crew: not found`. npm doesn't link a package's own `bin` inside its own folder, and `dist/` doesn't exist before a build.
- **Fix:**
  - add npm scripts `"setup": "npm run build && node dist/cli/debt-crew.js setup"` and `"doctor": "node dist/cli/debt-crew.js doctor"` (keep the `bin` entry for global installs);
  - check that npm forwards flags after `--`, as in `npm run setup -- --yes --repo …`.
  - Update every user-facing mention:
    - the README Quick start: `git clone …`, `cd`, `npm ci`, `npm run setup`;
    - the finish box and `help`: `npm run doctor`;
    - `docs/setup-systemd.md`;
    - every fix hint that says `npx debt-crew`.
  - **Test:** the finish box and help text say `npm run doctor`, and no user-facing string says `npx debt-crew`.

## 2. AWS region is not asked for or saved
- The Bedrock check needs a region. The VM got it from `~/.aws/config` for the profile, but a user with only access keys, or a profile without a region, fails with "has no AWS region".
- **Fix:**
  - the secrets step asks for `AWS_REGION` (default: the region from the profile if one is found, else `us-east-1`) and writes it to `.env`;
  - `--yes` takes `AWS_REGION` from the environment, else from `--aws-region`, else uses the profile's region, else `us-east-1`;
  - `doctor` lists `AWS_REGION` presence.
  - **Tests:** a region is written to `.env`; `--aws-region` works; the default applies.

## Scope
`package.json` (scripts only), `src/setup/*`, `src/cli/debt-crew.ts`, `README.md` (Quick start only), `docs/setup-systemd.md`, and new tests. Don't edit existing tests unless one asserts the old `npx debt-crew` wording; then update only that string, and list it. No new dependencies. No NOSONAR.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.
