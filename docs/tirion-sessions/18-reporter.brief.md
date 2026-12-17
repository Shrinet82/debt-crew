# Brief 18: the morning report and the reporter agent

## Goal

Write an honest morning report for a run, built only from the ledger, with a
short summary paragraph from an Omega agent whose numbers are checked
against the facts, and post it to Discord once if a webhook is set.

## Context

- Read `AGENTS.md` first, then `src/ledger/db.ts`, `src/runlog.ts` (brief 11),
  `src/models.ts` and `src/agents/dispatcher.ts` (brief 17, for how the
  Omega agent and Bedrock model are wired), `src/memory/` (benchmark and
  decisions), `src/reasons.ts`, `src/config.ts` (`discordWebhookUrl`),
  `systemd/debt-crew-report.service` (it runs `dist/report-cli.js`).

## Scope

1. **`src/report/facts.ts`:** `buildFacts(ledger, runId)` returns a typed
   object, read only from the ledger:
   - run id, kind, start and end (IST), whether it exited cleanly;
   - items tried, kept, rejected (count per reason, with the sentence from
     `reasons.ts`), pull request numbers and links
     (`https://github.com/<target repo>/pull/<n>`) for kept items;
   - pauses, resumes (`resumed` events), `stopped_between` events,
     `needs_you` events;
   - Tirion runs used, total Tirion seconds and tokens;
   - Bedrock calls, tokens and dollar cost (from dispatcher and reporter
     events);
   - memory: snapshot size, examples shown per item (count);
   - human decisions imported during the run;
   - **crew down:** the latest `process_started` has no later
     `process_exited` and the latest `heartbeat` is older than 90 seconds →
     `down_since` = that heartbeat's time.
2. **`src/report/template.ts`:** `renderReport(facts, summary | null)`
   Markdown with sections: Summary, Kept pull requests, Rejected items, Crashes
   and resumes, Memory, Usage, Needs you. Every number comes from the facts.
   If `summary` is null: "Summary unavailable." If the crew was down: a first
   line "The crew was down since HH:MM IST."
3. **`src/agents/reporter.ts` + `prompts/reporter.md`:** an Omega agent on
   `models.agent` writes at most 80 words from the facts JSON, and must
   mention any rejection, crash or "needs you". **Number check:** every
   number in the paragraph (a run of digits, optionally with one `.` and
   digits, optionally followed by `%`) must equal a number that appears in
   the facts (compare as numbers; a percentage must equal a percentage the
   facts contain). Number words (one to twenty) are not allowed; if any
   appear, or any number fails the check, or the call fails or takes more
   than 60 seconds, the summary is null. Write `report_summary` with tokens,
   cost and whether it passed.
4. **`src/cli/report.ts`** (built to `dist/report-cli.js`; adjust the build
   if needed) and npm script `report`: `--run-id <id>` or, without it, the
   latest `night-` run that has no `report.md` yet. Writes
   `.nightshift/runs/<id>/report.md`.
5. **Discord:** if `DISCORD_WEBHOOK_URL` is set, post the first 1,900
   characters of the report once, with `?wait=true`. Before posting, check
   for `.nightshift/runs/<id>/discord.json`; if it exists, do not post.
   After a successful post, write that file with the message id. The webhook
   URL is a secret: never print or log it.

## Tests (fake model, fake fetch, fixture ledger)

- Facts from a fixture ledger with kept, rejected, a resume and a
  `needs_you`.
- Crew down detected; a clean exit is never "down".
- Template sections; "Summary unavailable." when null.
- Number check: a paragraph with an invented number is dropped; a valid one
  is kept; a number word is dropped.
- Discord: posts once, a second run does not post, an error leaves no
  `discord.json`, the URL never appears in output.
- Existing tests still pass.

## Must not

No new dependencies, no `git commit`, no real network in tests, no change to
verdict rules or SonarQube settings.

## Done when

    PATH=/usr/bin:$PATH npm run build
    PATH=/usr/bin:$PATH npm run typecheck
    PATH=/usr/bin:$PATH npm run lint
    PATH=/usr/bin:$PATH npm test

all exit 0.

Stop and report if blocked. Do not work around a failing check.
