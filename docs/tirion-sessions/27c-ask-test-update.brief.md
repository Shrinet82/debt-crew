# Brief 27c: update one assertion that encodes the prices bug

## Goal
Make the full test suite pass after brief 27b by updating the one assertion that expects the old, buggy behavior.

## Context
- Brief 27b fix 1 makes `--chat` apply the config schema's defaults for `models.prices`. That is the required behavior: the live VM config has no `models.prices`, and the dashboard failed to start.
- `test/dashboard-ask.test.ts`, test "exits with EXIT_CONFIG when a field is missing or the provider is not supported", still asserts that `models: { agent: "bedrock:m" }` with no `prices` exits 78 with a `models.prices` error.
- That test was written in brief 27, on this same unmerged branch, for behavior that 27b replaced. **You may change that one assertion.** This is an explicit exception to the AGENTS.md rule, for this test only.

## What to do
- Replace only the missing-prices assertion. Make that config start chat with the default prices, or drop the case if `test/chat-answers.test.ts` already covers it; say which you did.
- Keep the rest of that test as it is: an unsupported provider still exits 78, and no credential appears in the output.
- Change nothing else.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.

Stop and report if something blocks you.
