# Brief 30c: setup wizard, chunk C (prepare, dry run, systemd, finish, docs)

## Goal
Finish the wizard in `docs/tirion-sessions/30-setup-wizard.brief.md` (read all of it, the full spec). Chunks A and B are done and committed (`src/cli/debt-crew.ts`, `src/setup/*`): reuse their helpers and injection style.

This chunk covers spec steps 5 to 8 and the docs:
1. **Step 5, prepare:**
   - build the crew if `dist/` is missing or older than `src/` (`npm run build`);
   - clone the target and install its deps through the existing prepare code path (`src/crew/prepare.ts`). Don't write a second clone routine.
2. **Step 6, dry run:** a short fake run with `DEBT_CREW_FAKES=1` and its own run id (`setup-dryrun-<timestamp>`). Print "dry run ok: N items handled" or the error. `--skip-dry-run` skips it.
3. **Step 7, systemd** (ask; default yes on Linux with a user manager; `--no-systemd` skips):
   - add `systemd/debt-crew-dashboard.service` (`Restart=on-failure`, `EnvironmentFile` the `.env`, `ExecStart` the dashboard on port 8787 with the default config path);
   - install the units (same logic as `scripts/install-units.sh`), then enable the night timer, the report timer and the dashboard service;
   - print the linger command if linger is off.
4. **Step 8, finish:** a summary box with when the next night window starts (IST), the tunnel command `ssh -L 8787:localhost:8787 <host>`, `http://localhost:8787`, and `npx debt-crew doctor`.
5. **Fix two bugs seen in chunk B's smoke test:**
   - the Node check prints "need >= >=22.18": print the version range once, as "need 22.18 or newer";
   - when a required machine check fails, `setup` and `doctor` must exit 1, and `setup` must not continue to the questions. Check the real exit code.
6. **Docs:**
   - a README "Quick start" section: `git clone …`, `npm ci`, `npx debt-crew setup`, and a short table of the 8 steps;
   - update `docs/setup-systemd.md` to point at the wizard, keeping the manual steps as a fallback.
   - Don't write other README sections.
7. `setup` now runs all 8 steps. `help` no longer says "more steps coming".

## Scope
`src/setup/*`, `src/cli/debt-crew.ts`, `systemd/debt-crew-dashboard.service`, `README.md` (Quick start only), `docs/setup-systemd.md`, and new tests. No new dependencies. Don't edit existing tests. No NOSONAR.

## Tests (injected exec, fs and fetch; no real systemd, network or clone)
- Prepare calls the build when `dist/` is stale and the prepare path once.
- A dry-run success and a failure.
- The systemd step issues the expected `systemctl --user` commands, and skips with `--no-systemd`.
- The finish box contains the tunnel command and the next window time.
- The Node message wording, and the exit code 1 when a required check fails.
- The full `setup --yes` flow with all flags runs steps 1 to 8 with fakes.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.

Stop and report if something blocks you.
