# Brief 31: Ask the crew, well-formatted correct answers, and chat cost on the Usage page

## Goal
Fix what the user saw on the live Ask page:
- answers shown as raw markdown;
- a wrong "first PR" answer;
- no code shown when asked for it;
- a tokens/$ line under every answer that belongs on the Usage page instead.

## What the user saw (real, on the VM, Nova Pro)
1. Q: "what was the first pr of the night ??" A: "The first PR of the night run `night-2026-12-18` was #1." **Wrong:** the first was #69. The agent called `list_runs` and `get_run`; nothing in the tool output says which PR came first, so it guessed.
2. Q: "what issue you solved and how did you do it what files you touched show me code before and after as well". A: it named PR #69 and `src/lib/regex.js`, then sent the user to the PR link **instead of showing the diff**. It never called `get_item`, which returns the diff.
3. The answers show raw markdown: backticks, and `[https://…](https://…)`.
4. Under each answer: "Looked at … · 9822 input + 117 output tokens · $0.0082". **The user doesn't want tokens or cost in the chat.**

## What to build
1. **Safe formatted answers** (`src/dashboard/ask.ts`):
   - Render a small markdown subset on the server, **after escaping everything**:
     - paragraphs and line breaks;
     - `-`/`*` and `1.` lists;
     - `**bold**`;
     - `` `inline code` ``;
     - fenced code blocks;
     - `[text](url)` links, **only** for `https://github.com/<target repo>/…` and the dashboard's own paths. Any other URL becomes plain text.
   - Fenced blocks tagged `diff` (or whose lines start with `+`/`-`/`@@`) render like the item page's diff: mono font, `+` lines tinted kept-amber and `-` lines tinted pale, line-numbered when the hunk header allows.
   - Keep the existing linking of run ids, item ids and `#<pr>` (not inside code).
   - Never allow raw HTML from the model. Keep the existing CSP.
2. **Facts that make order questions answerable** (`src/agents/crew-chat.ts`):
   - `get_run` items include `decidedUtc` and `startedUtc` (use the existing `itemTimings`) and are sorted by decision time.
   - `list_runs` includes each run's start, end and kind.
   - Add a tool `get_item_diff(itemId, attempt?)` that returns the final (or given) attempt's diff, file, rule, the issue messages, and lines changed, with the diff capped at about 4,000 characters and a `truncated` flag. Or make sure `get_item`'s diff is not cut too short. Pick one, and say which.
3. **Prompt** (`prompts/crew-chat.md`) adds:
   - For "first", "last", "latest", "before" or "after" questions, use the decision times in tool results and never guess the order.
   - When asked about code, a fix, before/after or "how", call the item tool and **show the diff in a fenced `diff` block**, then explain it in one or two sentences.
   - Answer in short markdown: a one-line answer first, then bullets or the code block.
   - Write PRs as `#69`, never as raw URLs.
   - Use the conversation's earlier turns to resolve "it", "that PR" or "the first one".
4. **Remove tokens and cost from the chat UI.** Keep the quiet "Looked at: get_run, get_item" line, which is useful, and drop the numbers.
5. **Chat usage on the Usage page:**
   - The dashboard still never writes the ledger. Record each answered question's usage as one JSON line in `<dataDir>/chat-usage.jsonl`: `ts`, model, input and output tokens, cost, tool names. **No question or answer text.** Create the file with mode 0600.
   - The Usage page's "Chat" row (currently "not recorded") reads that file: calls, tokens and estimated cost, with the same live/bench toggle ignored for chat ("all time").
   - Add the chat cost to a separate KPI note, "chat $x (all time)". Don't mix it into the crew's cost per kept fix.
   - The `get_usage` tool includes the chat totals.
   - A missing file means zeros. A corrupt line is skipped.

## Scope
- `src/dashboard/*`, `src/agents/crew-chat.ts`, `prompts/crew-chat.md`, and new tests.
- No crew, schema, CI, lint or Sonar config changes. No NOSONAR. No new dependencies.
- **Existing tests:** if one asserts the tokens/$ line in the chat UI, you may update that assertion only (the user asked for it removed), and list it. Change no other existing test.

## Tests
- Markdown renderer:
  - escapes `<script>`;
  - renders the subset;
  - links only allowed hosts (an `https://evil.example` link becomes text);
  - renders diff blocks with tinted lines;
  - doesn't link ids inside code.
- `get_run` items are sorted by decision time and carry the times.
- The item diff tool returns the diff and truncates.
- The chat page HTML has no token or $ text.
- `chat-usage.jsonl` is written with no question or answer text, at mode 0600. The Usage page's Chat row sums it, and corrupt lines are skipped.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.

Stop and report if something blocks you.
