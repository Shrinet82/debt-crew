# Brief 30f: finish brief 30e

Read `docs/tirion-sessions/30e-doctor-tirion.brief.md`. Its session lost the stream; its work is in the tree (`src/setup/checks.ts`, `src/setup/cli.ts`, `test/setup-tirion-source.test.ts`). Keep it.

## One failing test, and the rule it encodes
`test/setup-wizard-a.test.ts` › "setup stops on a failed required check" runs `setup --tirion-bin /nope` where `/nope` doesn't exist, and expects exit 1 with a ✗. It now passes the check because the code falls back to the config or PATH.

**Rule:** when `--tirion-bin` is given explicitly, use only that path. If it's missing, that's ✗ with no fallback. Fall back to config `tirion.bin` and then PATH only when the flag is absent. Don't edit that test. Adjust any of your own new tests to this rule.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.
