# Brief 30e: doctor finds Tirion from the config

## Problem (seen on the VM)
`npm run doctor` reports "✗ Tirion: not found". Tirion is at `/home/ubuntu/.local/bin/tirion`, which is `tirion.bin` in the config, but doctor only looks on PATH (non-interactive SSH doesn't have `~/.local/bin` on PATH).

## Fix
- The Tirion check in `doctor` and in setup step 1 uses, in order: the `--tirion-bin` flag, then `tirion.bin` from the existing config, then PATH.
- Report which source was used ("from config").
- When the binary exists but isn't on PATH, show ✓ with a note, not ✗.

## Scope
`src/setup/*` and new tests. Don't edit existing tests. No new dependencies.

## Tests
- Config `tirion.bin` used when it's not on PATH.
- The flag beats the config.
- A missing config falls back to PATH.
- Absent everywhere gives ✗ with the hint.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.
