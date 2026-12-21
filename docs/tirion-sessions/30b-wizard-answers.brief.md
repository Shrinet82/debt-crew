# Brief 30b: setup wizard, chunk B (questions, secrets, live validation, writing files)

## Goal
Build the second chunk of the wizard in `docs/tirion-sessions/30-setup-wizard.brief.md` (read all of it, the full spec). Chunk A is done and committed: `src/cli/debt-crew.ts`, `src/setup/checks.ts`, `doctor.ts`, `output.ts`. Reuse its output helpers and its injection style.

This chunk covers spec steps 2, 3 and 4, plus `--yes` mode:
1. **Step 2, questions** (`src/setup/questions.ts`), with defaults from an existing config so a re-run is an edit. Includes the night report email question (`notify.githubIssue`) from the spec.
2. **Step 3, secrets** (`src/setup/secrets.ts`):
   - hidden input via `node:readline/promises` with muted echo; Enter keeps an existing `.env` value;
   - **live validation** with injected fetch, a short timeout, and a fix hint on each failure. Covers GitHub target-repo push permission, crew-repo access, the Sonar project, a minimal Bedrock call (behind an injected function, so tests use no network) and the Discord URL shape.
   - Wire this validation into `doctor` through the hook chunk A left (`doctor --live`).
3. **Step 4, write files** (`src/setup/write.ts`):
   - the config validated with `configSchema` before writing, a diff summary and a confirmation when it already exists;
   - `.env` at mode 0600, with a timestamped backup (also 0600) of any existing one;
   - refuse to continue if `.env` isn't in `.gitignore`;
   - **never write a partial `.env` when a validation failed.**
4. **`setup --yes`:** every answer from flags or the environment, as listed in the spec. Missing required values exit with `EXIT_CONFIG` and list what's missing.
5. `setup` now runs steps 1 to 4, then prints "steps 5 to 8 not built yet".

**Secrets never appear in stdout, stderr, logs or error messages.** Use the existing redaction helpers. Tests use a sentinel token string and assert it never shows.

## Scope
`src/setup/*`, `src/cli/debt-crew.ts`, and new tests. No new dependencies. Don't edit existing tests. No NOSONAR.

## Tests
- A scripted prompt flow writes a config that passes `configSchema`, and a `.env` at 0600.
- A re-run uses the existing values as defaults.
- Each failing live check gives ✗ with a hint, exits non-zero, and writes no `.env`.
- `.env` missing from `.gitignore` refuses to continue.
- `--yes` with missing flags exits `EXIT_CONFIG` listing them; with all flags it completes.
- The sentinel secret appears nowhere in the output.
- `doctor --live` runs the validations.
- Coverage of `src/setup/` at 80% or more.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.

Stop and report if something blocks you.
