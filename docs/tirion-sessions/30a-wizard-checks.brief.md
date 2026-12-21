# Brief 30a: setup wizard, chunk A (CLI, machine checks, doctor)

## Goal
Build the first chunk of the wizard specified in `docs/tirion-sessions/30-setup-wizard.brief.md` (read all of it; it is the full spec). This chunk covers only:
1. the `bin` entry and `src/cli/debt-crew.ts` with subcommands `setup`, `doctor` and `help`. `setup` in this chunk runs only step 1 (machine checks) and then prints "next steps not built yet". Chunks B and C add the rest.
2. **Step 1, machine checks** (`src/setup/checks.ts`): exactly as in the spec, with ✓ / ! / ✗ and a fix hint on each; colours only on a TTY when `NO_COLOR` isn't set.
3. **`doctor`** (`src/setup/doctor.ts`):
   - the machine checks;
   - config validation (`configSchema` on the default config path);
   - presence of the `.env` keys (**never their values**);
   - systemd unit status via injected exec;
   - the dashboard reachable on 127.0.0.1;
   - the last run's exit and time from the ledger;
   - disk space.

   Exit 0 when all required checks pass; `--json` for machine output. Live secret validation comes in chunk B: leave a clear hook for it.
4. The shared output helpers (section headers `[1/8] Machine`, ✓ / ! / ✗ lines, an in-place "checking…" line on a TTY only) in `src/setup/output.ts`, used by later chunks.

All process, filesystem and fetch access is injected, so tests need no real machine state.

## Scope
`package.json` (`bin` only), `src/cli/debt-crew.ts`, `src/setup/*`, and new tests. No other changes. No new dependencies. Don't edit existing tests. No NOSONAR.

## Tests
- Each machine check passes and fails with injected exec/fs, and gives a fix hint on failure.
- `doctor --json` shape and the exit code follow the required checks.
- A missing `.env` key is reported by name; a sentinel secret value never appears in the output.
- `help` lists the subcommands.
- Colour off when not a TTY or `NO_COLOR` is set.
- Coverage of `src/setup/` at 80% or more.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.

Stop and report if something blocks you.
