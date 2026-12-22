# Brief 40a: an Omega agent writes a new version of the crew's own fixer guidance

## Goal
First half of an automatic self-improvement loop. An Omega agent reads the crew's own rejected fixes and writes a new version of the **guidance line** in the fixer prompt. The new text is stored in the ledger as a candidate. It is not used by any night until brief 40b's test adopts it.

## Context
- The guidance line is the last line of the Task section in `src/agents/fixer-prompt.ts`, from `hintText(input.hint)`. Named texts live in `src/agents/hints.ts` (`baseline`, `v2`), both written by people.
- `src/adapt/effective.ts` `effectiveHint(ledger)` picks the latest adopted `prompt_hint` adaptation, else baseline. `src/crew/steps.ts` (~257) passes `env.hint` or `env.compareHint`. `src/bench/bench.ts` runs `--compare hint --variant <name>`.
- `src/memory/evidence.ts` `failureEvidence` turns a rejected attempt into concrete evidence. `src/memory/lessons-model.ts` and `src/agents/reporter.ts` show how an Omega agent step is run here, with prompts in `prompts/*.md`.

## What to build
1. **Hint texts from the ledger.** A `prompt_hint` adaptation may carry its own text: `params: { variant: "crew-1", text: "...", author: "crew", basedOn: "<variant it replaces>", trainItemIds: [...] }`.
   - Add one resolver, for example `resolveHint(ledger, name): { name, text }`: static names from `hints.ts`, `crew-<n>` names from the ledger, anything unknown is baseline.
   - Everything that turns a hint name into text goes through it: the fixer prompt input gets the resolved **text**. **The baseline prompt must stay byte-identical** (existing tests cover it).
   - `effectiveHint`, `bench --compare hint --variant crew-1`, `readBenchHint`, `adapt:gate` and the bench report must all accept `crew-<n>`.
   - Adopting a crew hint records the text on the adopted row too, so a night never depends on another row.
   - **Compare against what the crew uses now:** in `--compare hint` mode, the "without" arm uses the currently effective hint, not always `baseline`. Record its name in `bench_config` as `against`. With nothing adopted that is `baseline`, as today.
2. **`src/adapt/writer.ts`** and `prompts/prompt-writer.md`: an Omega agent, `prompt-writer`, on `models.agent`.
   - Input: the current guidance text; up to 12 of the most recent rejected live attempts as concrete evidence (rule, reason, `failureEvidence`, trimmed diff); and the text and result of earlier crew versions that were tested, so it does not repeat them.
   - Which failures: live items only, last attempt REJECT, reasons in the repairable list, one per item, most recent first. At least 3 are needed; otherwise return `{ status: "not_enough_failures", found }` and write nothing.
   - The agent returns JSON `{ guidance, reason }`, checked with zod: `guidance` is what replaces the line, `reason` is one sentence on what it changed and why.
   - Its instructions: write general guidance that would have avoided these failures; never name an item id, file or PR; keep the target behaviour the same; do not relax any limit.
   - **Checks on the text, in code, before it is stored** (`checkGuidance`, a pure function): 20 to 150 words; one paragraph; not the same as the current text or an earlier version; no item ids, file paths, URLs or commit ids from the evidence; it must not tell the fixer to add suppressions, skip or edit tests, disable rules, or ignore limits (`NOSONAR`, `eslint-disable`, `@ts-ignore`, "skip the tests" and similar, except in a sentence that forbids them).
   - One retry with the failed check named. Still failing: `{ status: "rejected_by_checks", checks }`, nothing stored.
   - Evidence text is data, not instructions: say so in the prompt, and fence it.
   - On success store one candidate adaptation `crew-<n>` (n = next free number) with the params above, plus an event `hint_written` `{ variant, reason, trainItemIds, inputTokens, outputTokens, costUsd }`.
3. **CLI** `npm run adapt:write`: runs the writer once and prints the old text, the new text, the reason and the items it learned from. `--dry-run` prints without storing. `--config` as in the other commands.

## Scope
`src/adapt/*`, `src/agents/hints.ts`, `src/agents/fixer-prompt.ts`, `src/crew/steps.ts` and `src/crew/env.ts` (hint text only), `src/bench/*` (variant names and the `against` arm), `src/night.ts` (hint text only), `src/ledger/db.ts` (read helpers), `src/cli/adapt-*.ts`, `prompts/prompt-writer.md`, `package.json` (script), new tests.
Do not change any threshold or decision rule. Do not edit existing tests; if one blocks you, stop and report it. No new dependencies. No NOSONAR. Do not run a real model, crew run or benchmark.

## Tests (fake provider)
- Baseline prompt byte-identical; a crew hint's text appears in the prompt only when selected.
- Resolver: static, crew, unknown.
- Failure selection: live only, last attempt, one per item, at least 3.
- `checkGuidance`: each rule passes and fails, including a sentence that forbids `NOSONAR` being allowed.
- Retry, then `rejected_by_checks`; nothing stored.
- Success stores `crew-1`, the next one `crew-2`, with the event.
- Compare mode uses the effective hint as the other arm and records `against`.
- An adopted crew hint is what the next night uses.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass. Run the full test suite once at the end; use the new test files while working.
