# Brief 17: the dispatcher agent (orders the queue)

## Goal

Add the planner role: an Omega agent on Amazon Bedrock (Nova Lite) that
orders the next queued items and gives a one-line reason for each, with a
safe fallback order when the model fails.

## Context

- Read `AGENTS.md` first, then `src/night.ts` (the loop's next-item choice),
  `src/ledger/db.ts` (`nextItem`), `src/memory/record.ts` (`ruleRecord`),
  `src/config.ts` (`models.agent`, default `bedrock:amazon.nova-lite-v1:0`).
- Omega (`@future-agi/omega-core`) has `defineWorkflow`, `agentStep(id,
  agentLike, options)`, `OmegaRuntime`, `AgentWorkflowRunner`, and a Bedrock
  provider (`createBedrockProviderFromModel`, `BedrockConverseProvider` in
  `dist/bedrock-provider.d.ts`) that signs requests itself (no AWS SDK). It
  reads credentials from the `AWS_PROFILE` named profile (a static-key
  profile with a region on this machine). Read the `.d.ts` files to wire it;
  do not add packages.
- The crew's night `.env` sets `AWS_PROFILE`. The systemd unit passes only
  `.env` and `PATH`, so HOME must also reach the provider (it is set by
  systemd for user units).

## Scope

1. **Schema:** `items.plan_rank INTEGER` (add with `PRAGMA table_info` check;
   in `schema.sql` for new ledgers).
2. **`src/models.ts`:** `createAgentModel(config, env)` returns the Omega
   model provider for `models.agent`, with a total timeout of 60 seconds per
   call. Tests inject a fake provider instead.
3. **`src/agents/dispatcher.ts` + `prompts/dispatcher.md`:** an Omega
   workflow `plan` with one `agentStep`.
   - **When:** at run start, and whenever every ranked queued item has been
     tried (no queued item has a `plan_rank`). It takes the next 20 queued,
     unpaused, non-benchmark items by `rowid`.
   - **Input** per item: id, rule key, file, number of issues, severity, the
     file's length in lines (from the target clone at `base_sha`; null if
     unreadable), and the rule record.
   - **Output** checked with zod: `{ order: [{ id: string, reason: string }] }`.
     Valid if every id is one of the 20 and no id repeats. Ids left out are
     appended in fallback order; that is still valid.
   - **Stored:** `plan_rank` 1..20 for those items in one transaction, plus a
     `dispatcher_order` event with the order, reasons, model id, input and
     output tokens. A restart that finds ranked queued items reuses them and
     makes no model call.
   - **Fallback:** invalid output, a model error or a timeout: severity order
     (BLOCKER, CRITICAL, MAJOR, MINOR, INFO), then `rowid`; store those
     ranks and write `dispatcher_fallback` with the error kind (no secrets).
   - **Hand-off:** the existing "dispatcher → fixer" hand-off event stays as
     it is.
4. **Loop:** the next-item choice takes the in-flight item first, then the
   queued item with the lowest `plan_rank`, then (no ranked items left) calls
   the dispatcher again.
5. **`src/cli/dispatcher-once.ts`** and npm script `dispatcher:once`: runs
   the dispatcher once against the real ledger and config and prints the
   order (used by hand to check Bedrock access). It writes no ranks unless
   given `--store`.
6. **Cost:** add `models.prices` to config with defaults
   `{ inputPerMillion: 0.06, outputPerMillion: 0.24 }`; the event's detail
   includes the computed dollar cost.

## Tests (fake model provider, no network)

- A valid order is stored and used by the loop.
- Unknown id, repeated id, bad JSON, a thrown error and a timeout each fall
  back to severity order and write `dispatcher_fallback`.
- Missing ids are appended; still counted as valid.
- A restart reuses stored ranks without calling the model.
- Benchmark-reserved and paused items are never sent to the model.
- Existing tests still pass.

## Must not

No new dependencies, no `git commit`, no real Bedrock call in tests, no
change to verdict rules or SonarQube settings.

## Done when

    PATH=/usr/bin:$PATH npm run build
    PATH=/usr/bin:$PATH npm run typecheck
    PATH=/usr/bin:$PATH npm run lint
    PATH=/usr/bin:$PATH npm test

all exit 0.

Stop and report if blocked. Do not work around a failing check.
