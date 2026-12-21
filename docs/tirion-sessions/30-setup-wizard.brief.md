# Brief 30: `npx debt-crew setup`, a terminal setup wizard, plus `doctor`

## Goal
Make installation one command. `npx debt-crew setup` checks the machine, asks a few questions, validates secrets live, writes the config and `.env`, prepares the target, runs a fake dry run, and optionally installs the systemd units. `npx debt-crew doctor` re-runs every check later.

## Context
- Today setup is manual, spread over `docs/setup-systemd.md`, `debt-crew.config.example.json`, a hand-written `.env` and `scripts/install-units.sh`.
- **Config:** schema in `src/config.ts` (`configSchema`, `loadConfig`); the default location the units use is `~/.debt-crew-work/debt-crew.config.json`.
- **`.env` keys** the crew reads:
  - `GITHUB_TOKEN`, `SONAR_TOKEN`;
  - AWS credentials for Bedrock (`AWS_PROFILE`, or `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`/`AWS_REGION`);
  - optional `DISCORD_WEBHOOK_URL`.
  Check `src/` for any others.
- **systemd:** `systemd/*.service|timer` and `scripts/install-units.sh`.
  - The units expect the repo at `%h/debt-crew` and the config at `%h/.debt-crew-work/debt-crew.config.json`.
  - The dashboard runs as `node dist/cli/dashboard.js --config <config> --port 8787`. There is no dashboard unit file in `systemd/` yet: add one (`debt-crew-dashboard.service`, `Restart=on-failure`, `EnvironmentFile` the `.env`).
- The fixer runs through Tirion (`tirion.bin` in the config).
- **Fakes:** `DEBT_CREW_FAKES=1` makes the crew use fakes and a separate `demo` data dir (`dataDirOf` in `src/night.ts`). Use that for the dry run.
- `src/crew/prepare.ts` clones the target repo into the work dir and installs its deps.

## What to build
1. **A `bin` entry in `package.json`:** `"debt-crew": "dist/cli/debt-crew.js"` with subcommands `setup`, `doctor` and `help`. No new dependencies: use `node:readline/promises` for prompts and hide secret input by muting echo.
2. **`setup` steps**, each printed as a numbered section with ✓ / ✗ / ! and a one-line fix hint on failure:
   1. **Machine checks:**
      - Node ≥ the `engines` version, `git`, `gh` (optional), the Tirion binary (`tirion --version`; path asked or detected), `bwrap` (warn), systemd user manager (warn), and linger (`loginctl show-user $USER -p Linger`; warn with the sudo command).
      - Check `~/.debt-crew-work` is writable, and free disk ≥ 2 GB (warn).
   2. **Questions**, each with defaults from an existing config if present, so re-running setup is an edit, not a reset:
      - target repo `owner/name` (validated format), default branch, and the install/build/test/lint commands (defaults from the example config);
      - Sonar org and project key;
      - night window start and drain-by (`HH:MM`, validated);
      - fixer runs per night, Tirion profile and model;
      - agent model and chat model (defaults Nova Lite and Nova Pro);
      - **night report email:** the GitHub username to @mention (default: the owner of the crew repo, which comes from `git remote get-url origin`). This writes the `notify.githubIssue` block (`repo` = the crew repo, `mention`, `label: night-report`). The report is emailed through a GitHub issue opened by `.github/workflows/night-report.yml`.
   3. **Secrets:**
      - hidden input for `GITHUB_TOKEN` and `SONAR_TOKEN`; the AWS profile name or keys; optional Discord webhook. Keep existing `.env` values when the user presses Enter.
      - **Validate each live** with a short timeout:
        - GitHub: `GET /repos/<repo>` succeeds and has push permission;
        - Sonar: the project key exists in the org;
        - GitHub, crew repo: the token can send `repository_dispatch` to the crew repo (needs Contents: write). Check with a `GET /repos/<crew repo>` and report the fine-grained token fix hint if a later dispatch test fails;
        - Bedrock: one minimal call to the agent model;
        - Discord: only check the URL shape, and send nothing.
      - **Never print, log or echo a secret value,** even in errors. Redact with the existing redaction helpers.
   4. **Write files:**
      - the config at the default path, validated with `configSchema` before writing; show a diff summary when it already exists, and ask before overwriting;
      - `.env` in the repo root with mode `0600`; back up an existing `.env` to `.env.bak-<timestamp>`, also `0600`.
      - Confirm `.env` is in `.gitignore`, and refuse to continue otherwise.
   5. **Prepare:** build the crew if `dist/` is missing or stale (`npm run build`), then clone and install the target through the existing prepare code path.
   6. **Dry run:** a short fake run with `DEBT_CREW_FAKES=1` and its own run id. Report "dry run ok: N items handled" or the error.
   7. **Optional systemd** (ask; default yes on Linux with a user manager):
      - install the units (reuse `scripts/install-units.sh` or the same logic);
      - enable the night timer, the report timer and the dashboard service;
      - print the linger command if linger is off.
   8. **Finish:** a summary box with the next steps:
      - when the next night window starts;
      - `ssh -L 8787:localhost:8787 <this host>`, then `http://localhost:8787`;
      - `npx debt-crew doctor`.
3. **`setup --yes`:** non-interactive. Every answer comes from flags (`--repo`, `--sonar-org`, `--sonar-project`, `--window 23:30-06:25`, `--runs`, `--tirion-bin`, `--no-systemd`, `--skip-dry-run`) or from the environment for secrets (`GITHUB_TOKEN`, …). Missing required values exit with `EXIT_CONFIG` and list what's missing.
4. **`doctor`:** runs the machine checks, config validation, secret presence and live validation, unit status (`systemctl --user is-enabled/is-active`), the dashboard reachable on 127.0.0.1, the last run's exit and time from the ledger, and disk space. Exit 0 when everything required passes, 1 otherwise. `--json` for machine output.
5. **Docs:**
   - a README "Quick start" of three commands (`git clone …`, `npm ci`, `npx debt-crew setup`) plus a short table of what setup does;
   - update `docs/setup-systemd.md` to point at the wizard and keep the manual steps as a fallback.
   - **Don't** write other README sections; the maintainer writes those.

## Design of the output
- Plain, calm terminal output. Section headers like `[3/8] Secrets`. ✓ in green, ! in yellow, ✗ in red, only when stdout is a TTY and `NO_COLOR` isn't set.
- No spinners that break logs: use a single "checking…" line updated in place only on a TTY.
- No em dashes in any text.

## Scope
- New `src/cli/debt-crew.ts` and `src/setup/*` (checks, prompts, validate, write, systemd, doctor); `package.json` (`bin` only); `systemd/debt-crew-dashboard.service`; `README.md` (Quick start section only); `docs/setup-systemd.md`; new tests.
- Don't change crew behaviour, the dashboard, CI, lint or the Sonar config. No NOSONAR. No new dependencies. Don't edit existing tests.

## Tests (no network, no real systemd)
Inject fetch, exec and filesystem.
- Prompt flow with scripted answers writes a config that passes `configSchema`, and a `.env` with mode `0600`.
- Re-running with an existing config uses its values as defaults.
- Secrets never appear in stdout or stderr, including on validation failures (check with a sentinel token string).
- GitHub without push permission, a missing Sonar project and a failing Bedrock call each give a ✗ with a fix hint and exit non-zero, without writing a partial `.env`.
- `.env` missing from `.gitignore` refuses to continue.
- `--yes` with missing flags exits `EXIT_CONFIG` listing them; with all flags it completes.
- `doctor --json` reports each check, and the exit code follows the required checks.
- The systemd step calls the right `systemctl --user` commands (through the injected exec).
- Coverage on new code: 80% or more.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass, with no existing test changed.

Stop and report if something blocks you. Do not work around a failing check.
