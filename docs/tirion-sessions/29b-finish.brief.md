# Brief 29b: finish brief 29

## Goal
Finish brief 29 (`docs/tirion-sessions/29-dashboard-usage-search.brief.md`, read it first). The previous session stopped after writing most of the code and before writing its tests. **The uncommitted changes in the working tree are that session's work: keep them and build on them.**

## Current state (checked)
- `npm run build`, `npm run typecheck` and `npm run lint` pass.
- `npx vitest run`: 603 pass, 3 fail.
  1. `test/dashboard-ask.test.ts` › "answers 503 when chat is off": expects the reason to match `/--chat/`; it now says "chat unavailable: chat is off".
  2. `test/dashboard-ask.test.ts` › "lists the ask route in /api and serves the Ask page…": expects the page to contain "Chat is off".
  3. `test/item-detail.test.ts` › "has needed repair and kept after repair columns": expects the exact markup `<th class="num">needed repair</th>`. The new sortable headers changed the server markup.

## What to do
1. **Failures 1 and 2:** brief 29 section 5 changed the default (chat is on unless `--no-chat`). You may update **only those two chat-off assertions** to the new wording, for example `--no-chat` and "Chat unavailable". List them in your final message.
2. **Failure 3:** don't edit that test. Keep the server-rendered header cells exactly as plain `<th class="num">label</th>` (or `<th>label</th>`), and add sorting in the client script under the nonce:
   - it finds tables marked sortable (for example `data-sortable` on the `<table>`, not on the `<th>`);
   - it makes the headers keyboard-operable buttons;
   - it sets `aria-sort` at runtime.
3. **Check the work against brief 29.** Every point in sections 1–5 should be done. Fix what's missing:
   - amber-only verdict colours and the stripe pattern;
   - scrolling panels with the 720px fallback, `tabindex` and `aria-label`;
   - search with the count, `/` and Escape, `?q=`, and the empty state;
   - per-item time to fix, tokens, cost and lines changed;
   - the `/usage` page, `/api/usage` and the `get_usage` chat tool;
   - chat on by default, `--no-chat`, and a graceful 503 when unavailable.
4. **Write the tests listed in brief 29's "Tests to add".**
5. Run the full check and fix any failures in your own code, not in tests.

## Scope
Same as brief 29. No changes to existing tests other than the two chat assertions above. No NOSONAR, no new dependencies, CSP stays strict, keep duplication low.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.

Stop and report if something blocks you.
