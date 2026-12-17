# Brief 14: retrieval of similar past fixes (RAG) for the fixer prompt

## Goal

Before Tirion fixes an item, find up to 3 past outcomes that look like it
(same kind of problem, similar code) and show them in the fixer prompt, with
an honest label of how far each one was checked.

## Context

- Read `AGENTS.md` first, then `src/memory/` (briefs 12 and 13:
  `listMemoryOutcomes`, `ruleRecord`), `src/agents/fixer-prompt.ts` (it
  already has an optional `examples` field), `src/crew/steps.ts` (the `fixed`
  step builds the prompt), `src/crew/step.ts` (`runStep`), `src/reasons.ts`.
- Ranking uses Okapi BM25 from `@future-agi/omega-memory`, entry point
  `@future-agi/omega-memory/lexical`: `createBm25Index()` returns an index
  with `add(id, text)` and
  `scoreWithStatistics(query, admitted: ReadonlySet<string>, limit?)`, which
  returns `{ hits: [{ id, score, matchedTerms }], ceiling, ... }`. `ceiling`
  is the score an average-length document matching every query term once
  would get. The package's own tokenizer lowercases and splits on anything
  that is not `[a-z0-9_]`. The package is already in `node_modules` and the
  lockfile as a dependency of omega-core; add it to `package.json`
  `dependencies` with the same version as the lockfile (`1.4.2`), without
  running npm install.

## Scope

1. **`src/memory/tokens.ts`**: `splitIdentifiers(text)` inserts spaces at
   camelCase and PascalCase boundaries and between a run of capitals and a
   following capitalised word (`parseHTMLTag` → `parse HTML Tag`,
   `XMLHttpRequest` → `XML Http Request`), and replaces `_`, `-`, `.`, `/`
   with spaces. Linear time; no regular expression with nested or adjacent
   quantifiers (SonarQube rule S8786 flags those).
2. **`src/memory/retrieve.ts`**:
   - `buildMemoryIndex(rows)`: one document per outcome row, id
     `<item_id>:<attempt>`, text = `splitIdentifiers` of rule key, issue
     messages, file path, context, and the diff's added and removed lines
     (lines starting with `+` or `-`, not `+++`/`---`). Returns the index, the
     rows by id, and a snapshot hash (sha256 of the sorted ids, first 12 hex).
   - `retrieveExamples(memory, query, options)` where `query` has `itemId`,
     `ruleKey`, `issueMessages`, `file`, `context`:
     1. `admitted` = all ids except those of the same item;
     2. `scoreWithStatistics(queryText, admitted)`;
     3. keep hits with `score >= 0.3 * ceiling` (if `ceiling` is 0, keep none);
     4. order: same-rule hits by score, then other-rule hits by score;
     5. at most 1 failed example (verdict not KEEP, or `human_decision`
        `closed`);
     6. stop at 3.
     Return `[{ id, score, ratio, trust }]`, `trust` one of `merged`, `kept`,
     `failed`, `closed`.
3. **Prompt labels** (`fixer-prompt.ts`), section "## Similar past fixes":
   - `merged`: "Merged by a person."
   - `kept`: "Kept: passed tests and SonarQube, not yet reviewed by a person."
   - `failed`: "Failed: <reason sentence from reasons.ts>."
   - `closed`: "Closed by a person without merging."
   Each example shows its rule, file, the label and the diff in a `diff` code
   block. Diff cut to 1,700 characters (1,200 for `failed` and `closed`).
   With `withMemory: false` (brief 13) the section is left out.
4. **Stable on resume.** Retrieval runs once per (item, attempt). Store its
   result as a ledger step named `memory` for that attempt (use `runStep`, so
   a replay returns the stored result) before the `fixed` step launches
   Tirion: `{ snapshot, examples: [{ id, score, ratio, trust }], withMemory }`.
   The `fixed` step rebuilds the prompt from that stored result (reading the
   example rows from the ledger by id), so a crash and replay sends Tirion
   the same examples. Write one `memory_retrieved` event with the stored
   result when the step first runs. `memory` is not one of the 8 attempt
   steps in `ATTEMPT_STEPS`; it is an extra row run inside `fixed` before
   Tirion, like a sub-step, and must not change step numbering in events.
5. **The index** is built once per process from `listMemoryOutcomes` at run
   start (after the decision import) and passed through the crew deps; write
   a `memory_snapshot` event with its row count and hash.

## Tests

- `splitIdentifiers` cases above, plus empty string and long input.
- Retrieval on fixture rows: same-rule before other-rule; the item's own rows
  are never returned; the floor drops weak hits; `ceiling` 0 gives none; at
  most 1 failed; at most 3; trust from verdict and human decision.
- Prompt: each label; size caps; no section with `withMemory: false` or no
  examples.
- Resume: a crash after the `memory` row and before Tirion; the replay uses
  the same examples and writes no second `memory_retrieved`.
- Existing tests still pass.

## Must not

No other new dependencies, no `git commit`, no change to verdict rules or
the 8 attempt steps, no change to SonarQube settings.

## Done when

    PATH=/usr/bin:$PATH npm run build
    PATH=/usr/bin:$PATH npm run typecheck
    PATH=/usr/bin:$PATH npm run lint
    PATH=/usr/bin:$PATH npm test

all exit 0.

Stop and report if blocked. Do not work around a failing check.
