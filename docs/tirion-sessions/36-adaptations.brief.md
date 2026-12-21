# Brief 36: adaptations, the crew's record of changes to itself, adopted only on evidence

## Goal
Make the crew's self-improvement explicit and safe. Every change the crew can make to its own behavior is an **adaptation**: a lesson set, the repair loop, or a fixer prompt hint. An adaptation is **adopted only when a benchmark proves it helps**, and rejected or kept as a candidate otherwise. The night run uses only adopted adaptations. The dashboard shows the whole history with its evidence.

## Context
- **Lessons** already work this way: candidate → promoted by `lessons:gate --label <l>` (`src/memory/gate.ts`) when a with/without benchmark gives `memory_helps`. The real ledger has with/without benchmarks `after-trial1`, `hard1`, `hard2` and `hard3` (verdicts not_testable / inconclusive), so the lessons were never promoted.
- **Repair:** config `repair.maxRounds` (default 1) is used directly in `src/night.ts` (~line 370). The repair replay benchmark `repair1` (`src/bench/repair-replay.ts`, report in `src/bench/repair-report.ts`) gave 15 of 32 repaired, 46.9%, 95% Clopper-Pearson 29.1% to 65.3%.
- The benchmark stats helpers are in `src/memory/bench-stats.ts` and `src/bench/*`.

## What to build
1. **Ledger:** a table `adaptations` (migration in `src/ledger/db.ts`, safe to repeat), with columns:
   - `id`;
   - `kind` (`lessons` | `repair` | `prompt_hint`);
   - `name`;
   - `params` (JSON);
   - `status` (`candidate` | `adopted` | `rejected` | `retired`);
   - `evidence_label` (the bench label);
   - `verdict`, `effect`, `ci_low`, `ci_high`, `n`;
   - `decided_utc`, `note`, `created_utc`.

   An `adaptation_decided` event is recorded on each decision.
2. **`src/adapt/gate.ts`:** `decideAdaptation(ledger, kind, label)`. Pre-registered rules, written as constants with a comment, and never changed after seeing data:
   - **repair** (from a repair-replay label): adopt when n ≥ 15 and the 95% CI lower bound of the repair rate is above `REPAIR_ADOPT_MIN = 0.10`; reject when the CI upper bound is below 0.10; otherwise keep as a candidate. Store rate, CI and n.
   - **lessons** (from a with/without label): reuse the existing verdict. `memory_helps` adopts; `harm_signal` rejects; everything else stays a candidate. Keep `lessons:gate` working: it records the same decision as an adaptation.
   - **prompt_hint:** brief 37 adds the A/B, so leave a clear stub.

   Idempotent per (kind, label): re-running returns the recorded decision.
3. **CLI** `npm run adapt:gate -- --kind repair --label repair1` (and `--kind lessons --label hard3`). It prints the decision with its evidence in one or two lines. `npm run adapt:list` prints the table.
4. **The night run uses adoption:** the effective repair rounds are `config.repair.maxRounds` **if a repair adaptation is adopted**, else 0. Config stays the ceiling; adoption is the switch.
   - Log the effective value in the night's `process_started` or config event.
   - Add a config escape `repair.requireAdoption` (default true). When false, use the config value directly, as today.
   - Lessons already follow promotion: leave that logic alone.
5. **Dashboard:** a page "Self-improvement" (`/adapt`, a sidebar entry near Benchmarks).
   - A timeline of adaptations, newest first: kind, name, status chip (adopted amber / rejected pale / candidate outlined), the evidence label linked to `/bench`, the verdict, the effect or rate, the CI shown with the existing interval bar, and n.
   - A one-line headline built from data, for example "1 change adopted, lessons kept as candidate (inconclusive), 1 waiting for evidence".
   - A short explainer line: "The crew changes how it works only when a pre-registered benchmark shows the change helps."
   - The chat gets a read-only tool `get_adaptations`.

## Scope
`src/ledger/db.ts` (table and read/write helpers), `src/adapt/*`, `src/cli/adapt-*.ts`, `package.json` (scripts), `src/night.ts` and `src/config.ts` (the repair adoption switch only), `src/memory/gate.ts` (record the adaptation), `src/dashboard/*`, `src/agents/crew-chat.ts`, and new tests.
- Don't edit existing tests, except a chat tool count or a sidebar entry count, which may be bumped. List any you change.
- No new dependencies. No NOSONAR.

## Tests
- Repair rule: adopt with the real `repair1`-like numbers (15/32, CI 29.1 to 65.3); reject when the CI upper bound is under 0.10; candidate otherwise; n < 15 stays a candidate.
- Lessons map to the existing verdicts.
- Idempotency.
- Night effective repair rounds: 0 without adoption, config value with adoption, config value when `requireAdoption` is false.
- The migration is safe to repeat.
- The `/adapt` page renders the timeline and headline from a seeded ledger.
- `get_adaptations`.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.
