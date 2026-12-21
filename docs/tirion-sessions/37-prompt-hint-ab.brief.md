# Brief 37: the crew A/B tests a rewrite of its own fixer hint, and adopts it only if it wins

## Goal
Add the third adaptation kind, `prompt_hint`. The crew can benchmark a **rewritten fixer hint** against the current one on the same issues (a paired design), and the adaptations gate (brief 36) adopts the new hint only when the benchmark shows it helps. The night run then uses the adopted hint.

This brief builds and tests the mechanism. **It runs no benchmark.**

## Context
- The current hint is the last line of the Task section in `src/agents/fixer-prompt.ts`:
  > "For regex findings such as S8786, a fix usually means removing the ambiguity: anchor the pattern, use a possessive-style rewrite with lookahead, bound the repetition, or split into simple string checks."
- **Evidence that it's weak** (from the ledger):
  - fixers following "possessive-style rewrite with lookahead" produced the `(?=(…))\1` atomic-emulation trick, which SonarQube **still flags** (NEW_SONAR_ISSUES / GATE_FAILED);
  - one fixer dropped a regex literal's closing `/` (BUILD_FAIL: "Unterminated regexp literal").
- **Benchmarks:** `src/bench/bench.ts` runs paired arms `"with"` / `"without"` per item (the arm order is hashed per item), records a `bench_config` event, and `src/bench/report.ts` / `src/memory/bench-stats.ts` give the McNemar verdict (`memory_helps`, `harm_signal`, `inconclusive`, `not_testable`). Today the arms mean "lessons shown" vs "not".
- **Adaptations:** `src/adapt/gate.ts` (`decideAdaptation`, a `prompt_hint` stub), the `adaptations` table, `npm run adapt:gate`, and the `/adapt` page.

## What to build
1. **Hint variants** (`src/agents/hints.ts`): a small registry of named S8786 hint texts:
   - `baseline`: the current line, **unchanged**;
   - `v2`: a rewrite that
     - forbids the `(?=(…))\1` atomic-emulation trick, explaining that SonarQube still flags it;
     - prefers making alternatives mutually exclusive, removing nested or overlapping quantifiers, anchoring, bounding repetition (`{0,N}`), or replacing the regex with plain string operations;
     - insists on keeping exactly the same matched language;
     - says to check that every regex literal still closes with `/` and every group is balanced.

     Keep `v2` under 80 words.
   - `fixer-prompt.ts` takes the hint name from its input (default `baseline`) instead of the hard-coded line. **The baseline output must stay byte-identical to today's prompt.**
2. **Bench mode:** `bench --compare hint --variant v2` (with the existing `--set`, `--label`, `--until`).
   - The `"with"` arm uses hint `v2`; the `"without"` arm uses `baseline`.
   - Lessons are the same in both arms (default `off` in this mode, to isolate the hint).
   - Record `bench_config` with `{ kind: "prompt_hint", variant: "v2", lessons }`.
   - Refuse to mix modes on one label, as repair replay already does.
   - `bench:report` labels the arms "hint v2" vs "baseline" for these runs, with the same stats.
3. **Gate:** `decideAdaptation(ledger, "prompt_hint", label)`, with pre-registered rules as constants:
   - a verdict of `memory_helps` (that is, the with-arm wins) → adopt variant `v2`;
   - `harm_signal` → reject;
   - anything else → candidate.

   It stores the effect, the CI and n like the other kinds. Idempotent. `npm run adapt:gate -- --kind prompt_hint --label <l>`.
4. **The night uses the adopted hint:** the fixer prompt uses the hint of the latest **adopted** `prompt_hint` adaptation, else `baseline`. Log the hint name in the night's config event. Bench runs keep their own arm hints.
5. **Register the candidate:** `npm run adapt:propose -- --kind prompt_hint --variant v2` creates a `candidate` adaptation with `params { variant: "v2" }` and a note naming the evidence (the trick SonarQube still flags, and the unterminated literal). The `/adapt` page shows it as "waiting for evidence". **Don't run it here.**

## Scope
`src/agents/hints.ts`, `src/agents/fixer-prompt.ts`, `src/bench/*`, `src/adapt/*`, `src/cli/adapt-*.ts`, `src/night.ts` (hint selection only), `package.json` (scripts), `src/dashboard/adapt-page.ts` if needed, and new tests.
- Don't edit existing tests. The baseline prompt must stay byte-identical, so the existing prompt tests pass untouched.
- No new dependencies. No NOSONAR.

## Tests
- The baseline prompt is byte-identical (compare against a snapshot of today's prompt for a sample item).
- `v2` appears only when selected, and is under 80 words.
- Bench hint mode: the arms get the right hints, lessons are the same in both, `bench_config` is right, and mixing modes is refused (use the existing fake-fixer harness, `test/fakes/crew-harness.ts`).
- The gate's three outcomes, and idempotency.
- The night picks the adopted hint, else baseline.
- `adapt:propose` creates a candidate, and the page shows it.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.
