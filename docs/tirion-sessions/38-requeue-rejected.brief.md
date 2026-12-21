# Brief 38: retry previously rejected live items as new linked items

## Goal
Add `npm run requeue -- --rejected [--limit n] [--dry-run]`, which queues a **fresh retry** of every live item the crew rejected before. Tonight's run then retries them with the crew's adopted improvements (repair, suppression guard), and the reports compare before vs after on the same issues.

## Context
- The ledger (`src/ledger/db.ts`) is the only record. **Never delete or rewrite old steps or outcomes.**
- Live items: `items.bench_of IS NULL`. Statuses: queued, claimed, kept, rejected, window_end.
- Queued items reserved for benchmarks (`benchmark_items`, `benchmark_sets`) are not live work. **Never touch reserved items.**
- Attempt 1 is a first try, and attempts 2+ are repairs (`src/crew/repair.ts`), so a retry must be a **new item** that starts at attempt 1, not more attempts on the old item.
- Copies of items exist already for benchmarks (`bench_of`); retries must **not** use `bench_of`, because that would hide them from live runs.

## What to build
1. **Migration:** nullable `items.retry_of TEXT`, safe to repeat.
2. **`requeueRejected(ledger, opts)`** in a new `src/crew/requeue.ts`:
   - For each live item whose **final** status is `rejected`, that isn't benchmark-reserved, and that has no retry yet (no item with `retry_of` = its id):
     - insert a new item with id `<orig>-r1` (or `-r2`, … if a retry already exists for a retry);
     - same `rule_key`, `file`, `issue_keys` and `severity`; `status 'queued'`; `retry_of = <orig id>`;
     - `base_sha NULL`, so the normal prepare step picks the current target head;
     - `run_id` = the requeue's own run id (`requeue-<timestamp>`, created as kind `test`);
     - record a `requeued` event `{ from, to, previousReason }`.
   - `--limit` caps how many. `--dry-run` lists without writing.
   - Idempotent: running twice creates nothing new.
3. **CLI** `src/cli/requeue.ts` plus a `requeue` script in `package.json`. It prints a table: original id, rule, file, previous reason, new id.
4. **Reports and dashboard:** wherever an item shows (the item page, run tables, the morning report's item lists, the Reports CSV), show "retry of `<orig>`" with a link. The morning report gets a short section, **"Retries of earlier failures: kept X of N"**, listing each retry with the original's reason and the new verdict. Reuse the existing facts and template code.
5. The chat's item tool includes `retryOf`.

## Scope
`src/ledger/db.ts` (migration and helpers), `src/crew/requeue.ts`, `src/cli/requeue.ts`, `package.json` (script), `src/report/*` (the retries section), `src/dashboard/*` (the link and CSV column), `src/agents/crew-chat.ts` (field), and new tests. Don't edit existing tests. No new dependencies. No NOSONAR.

## Tests
- Requeue creates linked items for rejected live items only: not kept, not bench copies, not reserved.
- Idempotent, `--limit`, `--dry-run`.
- The new item starts at attempt 1 and gets dispatched by the night run (use the fake harness).
- The morning report's retries section counts correctly.
- The dashboard item page shows the retry link.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.
