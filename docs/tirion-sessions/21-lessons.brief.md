# Brief 21: lessons from past failures

Goal: turn the crew's rejected fixes into short written lessons, and show the relevant lessons to the fixer, so the crew learns from its own mistakes.

Context:
- Read src/memory/retrieve.ts, src/memory/stored.ts, src/agents/fixer-prompt.ts, src/crew/steps.ts (memory step around line 200), src/agents/dispatcher.ts (how an Omega agent on Bedrock is called, priced and logged), src/ledger/db.ts and src/ledger/schema.sql (tables and the migration style), src/cli/memory-import.ts (CLI style).
- Rejected outcomes are rows in `outcomes` with verdict REJECT and a reason_code (BUILD_FAIL, TEST_FAIL, GATE_FAILED, NEW_SONAR_ISSUES, TIRION_NO_CHANGE, ...), plus `diff`, `detail_error`, `issue_messages`, `rule_key`, `file`.
- A look at the 13 real rejections showed repeated mistakes. Examples: wrapping parts of a regex in lookaheads such as `(?!\s)` or `(?=(...))\1` (often a syntax error, so BUILD_FAIL, or SonarQube still flags it, so GATE_FAILED); dropping a `\b` (behaviour change, TEST_FAIL); replacing a regex with new code that SonarQube flags (NEW_SONAR_ISSUES).
- Bench copies (items with `bench_of` set) must work like other items. The memory step already hides an item's own outcomes from a bench copy (`excludeItemIds`).

Changes:
1. Ledger: a new table `lessons` (id TEXT PRIMARY KEY, rule_key TEXT NOT NULL, reason_code TEXT NOT NULL, text TEXT NOT NULL, source_item_ids TEXT NOT NULL as a JSON array, status TEXT NOT NULL one of candidate, promoted, retired, created_utc, status_utc, status_note TEXT). Create it in schema.sql (CREATE TABLE IF NOT EXISTS, safe on an existing ledger). Add small db functions to insert, list by status and rule, and set status with a note. A lesson id is a stable hash of rule_key, reason_code and the sorted source item ids, so re-running distill does not duplicate.
2. Distill (new src/memory/lessons.ts plus CLI src/cli/lessons-distill.ts, npm script `lessons:distill`, args `--config <path>`):
   - Group REJECT outcomes of non-bench items by (rule_key, reason_code). Skip TIRION_NO_CHANGE. Skip groups that already have a lesson with the same id.
   - For each group, call one Omega agent on the configured Bedrock model (`models.agent`, same provider setup and price logging as the dispatcher) with up to 5 of the group's diffs (changed lines only, capped), reason codes, detail errors (capped) and issue messages. Ask for one lesson of at most 2 sentences, in the form "Do not ...; instead ...", about what went wrong and how to avoid it. Validate the answer with zod (non-empty, at most 400 characters); on a bad answer or model error, record an event and skip the group.
   - Store each lesson as `candidate`. Record a `lesson_distilled` event with id, rule, reason, source ids and usage. Print a one-line summary per lesson.
   - Pure helpers (grouping, id hash, prompt text, answer check) get unit tests; the model call is injected so tests use a fake.
3. Use lessons in the fixer prompt:
   - Config `memory.lessons`: one of "off", "promoted", "candidate" (default "promoted"). "candidate" shows candidate and promoted lessons; "promoted" shows only promoted ones. Validate in src/config.ts, add to debt-crew.config.example.json.
   - In the memory step, pick lessons for the item's rule_key (at most 5, newest first), excluding any lesson whose source_item_ids include the item itself or its `bench_of` item (leave-one-out). Store the chosen lesson ids in the memory step result and the `memory_retrieved` event, so a replay gives the same lessons. When the arm is "without" (withMemory false), show none but record them as withheld, like examples.
   - src/agents/fixer-prompt.ts: a new section `## Lessons from past failures` after the task section, one bullet per lesson text, only when withMemory is not false and there is at least one lesson.
   - Tests: lesson selection (rule match, leave-one-out, status filter, cap), prompt section shown and hidden.

Scope: src/, test/, debt-crew.config.example.json, package.json scripts. Do not change the existing prompt text, CI, sonar settings, or any test you did not write in this task, except updating expected prompt or config output where the new optional section or field appears.

Done when: `npm run build && npm run typecheck && npm run lint && npm test` all exit 0.

Stop and report if blocked.
