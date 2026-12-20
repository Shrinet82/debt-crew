# Brief 27b: fixes from live testing of "Ask the crew"

## Goal
Fix the problems found when the chat agent from brief 27 ran against real Nova Lite and the real ledger.

## Problems seen live
1. **The dashboard won't start with chat on.**
   - `--chat` with the real config exits with `models.prices: Invalid input: expected object, received undefined`.
   - The crew's own config schema (`src/config.ts`) defaults `models.prices` (and `models.agent`). The chat CLI must apply **the same defaults from the same schema** rather than requiring the fields. Don't copy the default values.
2. **Wrong run on an item.**
   - Asked "Why was item 7be65c372a rejected?", the agent said it was rejected "during the test-b2 run".
   - `test-b2` is the run that **scouted** the item; `items.run_id` is the scout run.
   - Brief 26b fixed attribution for runs and the overview (`itemsWorkedInRun` in `src/ledger/db.ts`), but the item detail (`get_item` and the item page) still reports the scout run.
   - **Fix:** the item detail gives `scoutedIn` (the scout run) and, per attempt, the run that worked on it (`outcomes.run_id`, falling back as 26b does). The item page and the tool both show this.
3. **"Was it ever fixed?" can't be answered.**
   - The same item was later kept in the repair replay (copy `7be65c372a-repair1-repair`, attempt 2 KEEP), but `get_item` doesn't surface copies.
   - **Fix:** the item detail of an original lists its bench and repair copies (id, label, arm, final verdict and reason, attempts). The detail of a copy names its original with the original's final verdict. Show both on the item page too.
4. **"Does the repair loop work? Give me the numbers."**
   - The agent called `get_overview` and answered with live first-try and final rates as a raw float (`0.6470588235294118`).
   - The answer is in `get_benchmarks` (repair replay `repair1`: 15 of 32, 46.9%, interval 29.1% to 65.3%).
   - **Fix:**
     - Give every tool a description that says what questions it answers. For example, `get_benchmarks`: "Experiments: with/without memory A/B tests and repair-replay runs. Use for whether memory or repair works."
     - Add a short glossary to `prompts/crew-chat.md`:
       - live runs (kind night) vs bench runs (kind test);
       - with/without memory benchmarks and their verdicts;
       - repair replay (arm "repair") answers whether repair works;
       - attempt 1 = first try, attempt 2+ = repair;
       - copies of an item.
     - Make tools return rates already formatted as percentages with one decimal (e.g. `"46.9%"`), alongside the counts.
5. **Item ids written as PRs.** The agent wrote an item id as `#7be65c372a`.
   - **Fix:** the prompt says item and run ids go in backticks and `#` is only for PR numbers.
   - The answer linker must not link `#<hex id>` as a PR; only `#<digits>` is a PR.

## Also do
6. **Optional chat model.**
   - Add an optional `models.chat` (a model spec like `models.agent`) and an optional `models.chatPrices` to the config schema in `src/config.ts`.
   - Both fall back to `models.agent` and `models.prices` when absent.
   - Chat uses them; nothing else changes.
   - Document both in `debt-crew.config.example.json` with `"bedrock:amazon.nova-pro-v1:0"` and prices `0.8` / `3.2` per million, as an example.
   - The startup line names the chat model.
7. **Dashboard polish for the demo video:**
   - Chart labels and numbers in the inline SVG charts must render at least as large as the body table text at 100% zoom. Today they are tiny because the SVG is scaled down.
   - On the Runs page, rename the "repaired" column to "needed repair". Add a "kept after repair" count (items whose final attempt is KEEP and that had more than one attempt).

## Scope
- `src/agents/crew-chat.ts`, `prompts/crew-chat.md`, `src/dashboard/*`, `src/config.ts` (the two optional fields only), `debt-crew.config.example.json`, and new tests.
- Do not change crew behavior, the schema, existing tests, CI, lint or the Sonar config. No NOSONAR. No new dependencies.
- Keep duplication low.

## Tests to add
- `--chat` starts with a config that has no `models` block, using the schema defaults.
- Item detail of a live item scouted in run A and worked in run B:
  - `scoutedIn` is A, and the attempt shows B;
  - its copies are listed with their verdicts;
  - a copy's detail names its original.
- Tool descriptions are non-empty, and `get_benchmarks` mentions repair.
- Rates come back as percentage strings.
- The linker links `#123` to a PR but not `#7be65c372a`.
- `models.chat` and `models.chatPrices` are used when set, and fall back when absent.
- Runs page has "needed repair" and "kept after repair".

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass, with no existing test changed.

Stop and report if something blocks you. Do not work around a failing check.
