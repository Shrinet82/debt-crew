# Brief 29: amber charts, scrolling panels, search with per-item metrics, agent usage page, chat on by default

## Goal
Apply the user's review of the redesigned dashboard:
1. amber-only data colours;
2. panels that scroll inside themselves instead of the whole window;
3. search plus "time to fix", "tokens and cost" and "lines changed" on item lists;
4. a new page to monitor the agents' token use and cost;
5. chat on by default.

Read `.tastemaker/style-lock.md` first. Its new "Data encoding" section is binding.

## 1. Amber-only data colours
- Replace the green/red encoding of verdicts everywhere (bars, stacked bars, timeline ticks, inline bars, legends, verdict chips) with the style lock's Data encoding:
  - **kept:** solid `#a55d12`;
  - **rejected:** pale `#f1d9c2` fill with a 1px `#b07848` edge;
  - **kept after repair:** an amber diagonal-stripe SVG `<pattern>` (define it once per page in a hidden `<svg><defs>`, and reference it from charts).
- Verdict chips use the same family and always carry the word: kept = amber fill with white text; rejected = pale fill, edge, dark text; repaired = striped edge with dark text.
- Keep `ok` and `fail` only for system state (the live dot, errors).
- **Don't change the benchmark charts' design** (interval bars, dot plot). The user likes them. Just move them to the same palette if they use green or red.

## 2. Panels scroll, the page doesn't
- At viewport heights of 720px or more, the shell fills the viewport (`100dvh`) and the page body doesn't scroll.
- Each page lays out its panels in a grid that fits the viewport. Long content (tables, event feeds, diffs, the chat conversation, the file and rule lists) scrolls **inside its own panel**, with:
  - `overflow: auto`;
  - a sticky table header;
  - a subtle fade at the bottom edge when more content is below.
- Give each page a sensible split:
  - **Overview:** the KPI strip and timeline on top; below them, three panels side by side (rejection reasons, most touched files, experiments); the kept-fixes table fills the rest and scrolls.
  - **Runs:** the table fills the area and scrolls.
  - **Run/Live:** header and Now card on top; the items table and event feed side by side below, each scrolling.
  - **Item:** header on top; the attempts timeline scrolls in its own panel.
  - **Benchmarks:** the two cards each scroll inside if needed.
  - **Touch points:** rules, directories and files as three scrolling panels.
  - **Ask:** the conversation scrolls inside, and the input stays fixed at the bottom of the panel.
- Below 720px height, or 900px width, fall back to normal page scrolling.
- Keyboard: scroll panels are focusable (`tabindex="0"`) and labelled with `aria-label`.

## 3. Search and per-item metrics
- **Every item and issue list gets a search box** in its panel header: kept fixes on Overview, the items table on run pages, files on Touch points, and the runs table.
  - Client-side filter as you type over id, rule, file, reason and PR. Show "12 of 40" next to it.
  - `/` focuses the search box of the main panel, and Escape clears it.
  - Reflect the query in the URL (`?q=`) with `history.replaceState`, so a filtered view can be shared.
  - Empty result state: "No items match ‘<q>’".
- Add **sortable columns** (click a header to toggle asc/desc, with `aria-sort`) on those tables.
- **New per-item columns**, from a new read-only function in `src/dashboard/data.ts` (one query per run, not per row):
  - **Time to fix:** from the item's first step start to its final decision in that run, formatted like "4m 12s". Also show it as a tiny inline amber bar scaled to the table's max.
  - **Tokens:** the sum of `input_tokens + output_tokens` from the item's `model_usage` events, formatted compact (e.g. "113k"), with the cached input share in a tooltip.
  - **Cost:** the sum of `turn.estimated_usd_micros` from those events, as dollars ("$0.0044"). Mark it "estimate" in the column header tooltip, because the fixer runs on a subscription and the value is a local estimate.
  - **Lines changed:** from `outcomes.lines_changed` of the final attempt.
- The `model_usage` event detail looks like:
  ```
  { pricing_status: [{ provider, provider_profile, model, billing, ... }],
    turn: { input_tokens, output_tokens, reasoning_output_tokens, cached_input_tokens, estimated_usd_micros, subscription_covered_usd_micros, ... } }
  ```
  Parse defensively: missing fields count as 0.

## 4. New page: Agents and usage (`/usage`, sidebar entry "Usage")
Monitor how the agents are doing. All values come from the ledger.
- **Per agent:**
  - **fixer:** `model_usage` events. Model and provider from `pricing_status`.
  - **dispatcher:** the `dispatcher_order` / dispatcher events; check what they record.
  - **reporter:** `report_summary` events (`inputTokens`, `outputTokens`, `costUsd`, `model`).
  - **lessons distiller:** check whether `lesson_distilled` events carry usage.
  - **chat:** chat runs read-only and isn't in the ledger, so show "not recorded".

  For each agent: calls, input tokens, cached input, output tokens, reasoning tokens, and estimated cost.
- **KPI strip:**
  - total tokens;
  - estimated cost (with "subscription covered" shown separately when `billing` is subscription);
  - **cost per kept fix**;
  - tokens per attempt (mean and p90);
  - cache hit share (cached ÷ input).
- **Charts:** in the amber palette, matching the benchmark chart style the user likes.
  - Tokens per run as stacked bars (input, cached, output).
  - Cost per kept fix per run.
  - A dot plot of tokens per attempt, split kept vs rejected, so it shows whether failures burn more tokens.
  - Fixer budget per run: `fixer_state.runs_used` vs the run's budget where known.
- **Top spenders:** a scrolling table of items by tokens, with the same search, sorting and columns as section 3.
- Live/bench toggle as on Touch points (default: live).
- The JSON API gets `/api/usage` for the same data, and the chat agent gets a matching read-only tool `get_usage`. Describe it as "token use and cost per agent, run and item; use for questions about how much the agents spent".

## 5. Chat on by default
- **Chat is on unless the dashboard is started with `--no-chat`.** Remove the need for `--chat`; keep `--chat` as an accepted no-op for compatibility.
- When the model config or AWS credentials are missing, the dashboard still starts. The Ask page then shows a calm "Chat unavailable: <reason>" card, without the input, and `POST /api/ask` returns 503. The startup line says chat is on with the model name, or unavailable with the reason. Never print credential values.
- Update the existing CLI tests only where they assert that chat is off by default. **You may edit those specific assertions** (an explicit exception, since the requirement changed). List every test you changed in your final message. Change no other existing test.

## Scope
- `src/dashboard/*`, `src/agents/crew-chat.ts` (the new tool only), and new tests.
- No changes to crew behaviour, the schema, CI, lint or the Sonar config. No NOSONAR. No new dependencies. CSP stays strict: the client script stays under the nonce.
- Keep duplication low (Sonar fails above 3% duplicated new lines): share the table/search/sort/panel helpers across pages.

## Tests to add
- Verdict colours: no green or red hex in verdict charts and chips; the stripe pattern is defined and used for kept-after-repair.
- Panel layout: scroll panels have `tabindex="0"` and `aria-label`, and the CSS includes the 720px-height fallback.
- Search: the page includes the search input and data attributes the client filter uses; `?q=` prefills it.
- The per-item metrics function on a seeded ledger with `model_usage` events gives correct time to fix, token sums and cost, and handles missing fields.
- The usage page and `/api/usage` give correct per-agent sums, cost per kept fix and the cache share on a seeded ledger.
- The `get_usage` tool returns the same data.
- Chat on by default; `--no-chat` turns it off; missing credentials mean the server runs and asks return 503 with the reason.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass, and only the chat-default assertions named in section 5 were changed among existing tests.

Stop and report if something blocks you. Do not work around a failing check.
