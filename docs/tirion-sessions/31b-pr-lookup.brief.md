# Brief 31b: let the chat look up items by PR number

## Goal
Make "What issue did you solve in PR #69 … show me the code" work.

## What happened (live, Nova Pro)
- The agent called `get_item({ itemId: "69" })` and answered "Item 69 is not in the ledger".
- No chat tool finds an item by its PR number.

## What to do
1. `find_items` accepts `pr` (a number, or a string like "#69"), matching an item whose final or any attempt has that `pr_number`.
2. `get_item` (and the item diff tool from brief 31, if separate): when the id isn't found and looks like a PR reference (`#69` or digits only), resolve it through the PR number. The result says `resolvedFrom: "pr"`.
3. Tool descriptions and `prompts/crew-chat.md`: "PR numbers (`#69`) are not item ids: use `find_items({ pr })` first, then the item tool."
4. Keep the markdown renderer from brief 31. Also make it tolerate an unbalanced backtick: an unmatched `` ` `` is shown as a literal backtick and doesn't start inline code that swallows the rest of the line.

## Scope
`src/agents/crew-chat.ts`, `prompts/crew-chat.md`, `src/dashboard/markdown.ts`, and new tests. No other changes. Don't edit existing tests.

## Tests
- `find_items({ pr: 69 })` and `find_items({ pr: "#69" })` find the item.
- `get_item("69")` resolves through the PR when no item has that id; an item id that exists wins.
- An unbalanced backtick renders literally.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.
