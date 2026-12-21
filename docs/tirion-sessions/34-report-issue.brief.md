# Brief 34: email the morning report through a GitHub issue

## Goal
After each night's morning report, open a GitHub issue in the crew's own repository that @mentions the owner. GitHub then **emails** the owner the report, with no email service to set up. The issues also become an archive of the nightly reports.

## Why a dispatch plus a workflow
GitHub never notifies a user about their own actions. If the crew opened the issue with the owner's token, no email would arrive. So the crew sends a `repository_dispatch` event, and a **GitHub Actions workflow** opens the issue as `github-actions[bot]`. GitHub then emails the mentioned user (an @mention is a default email notification).

## Context
- `src/report/run.ts` `runReport(...)`: builds the facts, the Nova summary and `report.md`, then optionally posts to Discord (`src/report/discord.ts`). Entry: `src/cli/report.ts` (systemd `debt-crew-report.timer`).
- The crew's `GITHUB_TOKEN` has admin on the crew repo (`Shrinet82/debt-crew`). The repo has no `.github/workflows/` yet.
- Config: `src/config.ts` (`configSchema`), example in `debt-crew.config.example.json`.

## What to build
1. **Config** (optional block, off when absent):
   ```json
   "notify": { "githubIssue": { "repo": "Shrinet82/debt-crew", "mention": "Shrinet82", "label": "night-report" } }
   ```
   Validate `repo` as `owner/name` and `mention` as a GitHub login (`^[A-Za-z0-9-]{1,39}$`). Add it to the example config.
2. **`src/report/github-issue.ts`:** `dispatchReport(repo, token, runId, report, fetchFn)`.
   - `POST https://api.github.com/repos/<repo>/dispatches` with `{ event_type: "night-report", client_payload: { runId, title, body } }`.
     - title: `"Night report · <IST date> · <kept>/<tried> kept"`;
     - body: the report markdown, capped to fit GitHub's payload limit (about 60,000 characters, with a "truncated" line and the dashboard hint).
   - 10s timeout. Returns `{ ok, status?, error? }`.
   - **Never throws and never logs the token.** Redact with the existing helpers.
3. **`runReport`** calls it after writing `report.md`, when the notify block is set. Record a ledger event `report_dispatched` `{ ok, status, error }` for the run. **A failure never fails the report or the run.**
   - Idempotent: if `report_dispatched` with `ok: true` already exists for the run, don't send again.
4. **The workflow** `.github/workflows/night-report.yml`:
   - `on: repository_dispatch: types: [night-report]`;
   - `permissions: issues: write` and nothing else;
   - one job on `ubuntu-latest` that creates the issue with `gh issue create --repo "$GITHUB_REPOSITORY" --title "$TITLE" --body-file body.md --label night-report`, creating the label first if missing (`gh label create … || true`).
   - The body starts with `@<mention>, here is the report for <runId>.` The mention comes from a repository **variable** `NIGHT_REPORT_MENTION` if set, else `github.repository_owner`.
   - **Injection safety:** never put `client_payload` values directly into `run:` script text. Pass them via `env:` (for example `TITLE: ${{ github.event.client_payload.title }}`) and write the body with `printf '%s' "$BODY" > body.md`.
   - **Dedup:** skip when an open or closed issue already has `runId` in its title or body (`gh issue list --search "<runId> in:body" --state all`).
   - Pin `actions/checkout` is not needed; use only the preinstalled `gh`, with `GH_TOKEN: ${{ github.token }}`.
5. **Dashboard:** the Reports page shows per night whether the report was dispatched ("emailed via GitHub issue" with a link to `https://github.com/<repo>/issues?q=<runId>`), or the error.
6. **CLI:** `npm run report -- --dispatch-only --run <runId>` re-sends one night's existing `report.md` (for testing and for retries), using the same idempotency unless `--force`.

## Scope
- `src/report/*`, `src/cli/report.ts`, `src/config.ts` (the notify block), `debt-crew.config.example.json`, `.github/workflows/night-report.yml`, `src/dashboard/*` (the Reports page status), and new tests.
- Don't change crew behavior otherwise. No NOSONAR. No new dependencies. Don't edit existing tests.

## Tests (fake fetch, no network)
- The dispatch request: URL, method, headers (no token in any log), payload shape, title format, body truncation.
- Errors and timeouts return `ok: false` without throwing. `runReport` still writes `report.md` and records `report_dispatched` with the error.
- Idempotency, and `--force`.
- Config validation of `repo` and `mention`.
- The workflow file: parse it as text and check that `client_payload` appears only under `env:`, never inside a `run:` block; that the permissions are only `issues: write`; and that the dedup step exists.
- The Reports page shows the dispatch status.

## Done when
`npm run build && npm run typecheck && npm run lint && npx vitest run --maxWorkers=2` all pass.

Stop and report if something blocks you.
