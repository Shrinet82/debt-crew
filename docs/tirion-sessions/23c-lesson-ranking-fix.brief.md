# Brief 23c: fix lesson ranking so lessons are actually shown

Goal: `selectLessons` must show the best-matching lessons; today it shows none in real runs.

Context:
- Read src/memory/lessons.ts (`selectLessons`), src/memory/stored.ts, src/crew/steps.ts (the fixer step that calls `runMemoryStep`), src/memory/detail.ts (`numberedExcerpt` use), src/memory/retrieve.ts, test/lessons.test.ts.
- Bug 1: `selectLessons` keeps hits with `score >= SHOWN_SCORE_RATIO * scored.ceiling`. In omega-memory, `ceiling` from `scoreWithStatistics` is the highest score the query could earn, not the best hit's score. On the real ledger the best hit scored 53 against a ceiling of 112, so every lesson was dropped. Brief 23 asked for "at least half of the best score": compare against the best hit's score. Keep the `ceiling <= 0` early return.
- Bug 2: the fixer step passes `context: cut(content, 3000)`, the first 3000 characters of the file, so the lesson query is the file header (license, imports) instead of the flagged code. A lesson's `match_text` is the numbered excerpt around the flagged lines plus the failed diff's changed lines. For the lesson query, use the numbered excerpt around the item's flagged issue lines, built the same way `readOutcomeDetail` builds `context` (`numberedExcerpt` over the file content and the issue lines, capped at `CONTEXT_MAX_CHARS`). Leave the query used for `retrieveExamples` unchanged.
- Add a separate field for this (for example `lessonContext` on the memory step input) rather than changing `context`.

Tests:
- A ranking test where the best hit scores well below `ceiling` (realistic: a long query over short lesson texts) still returns the best lessons, and drops a lesson scoring under half of the best.
- A fixer-step test showing the lesson query uses the flagged lines: a lesson whose `match_text` matches code deep in the file (past the first 3000 characters, at the flagged line) is shown.

Scope: src/memory/lessons.ts, src/memory/stored.ts, src/crew/steps.ts, tests. Nothing else.

Done when: `npm run build && npm run typecheck && npm run lint && npm test` all exit 0.

Stop and report if blocked. Do not work around a failing check.
