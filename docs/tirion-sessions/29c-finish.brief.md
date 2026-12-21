# Brief 29c: finish brief 29b

## Goal
Finish briefs 29 and 29b (read both in `docs/tirion-sessions/`). The 29b session wrote most of the code and tests, then lost its provider stream. **The working tree holds its work: keep it.**

## State (checked)
- Build, typecheck and lint pass.
- 619 of 620 tests pass. The one failure: `test/crew-chat.test.ts` › "runs a scripted conversation through Omega's tool loop…" expects 9 tools; there are now 10, because brief 29 added `get_usage`.

## What to do
1. **You may update that one assertion to 10.** Brief 29 requires the new tool, so this is a requirement change. Change nothing else in that test.
2. Re-check brief 29's sections 1–5 and its "Tests to add". Finish anything still missing, and say what you finished.
3. List every existing test you changed, with the reason.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.

Stop and report if something blocks you.
