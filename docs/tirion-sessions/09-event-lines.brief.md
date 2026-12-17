# Brief 09: print each ledger event as a line, and a scanner-safe test token

## Goal

Make `night.js` print one line per ledger event to stdout, so a run's log
file shows what happened, and stop the secret scanner from flagging the
fake token in `test/git.test.ts`.

## Context

- Read `AGENTS.md` first.
- Events are written by `recordEvent` in `src/ledger/db.ts`. Today nothing
  reaches stdout, so `.nightshift/<run-id>.log` is empty after a real run.
  These logs will be committed to `runs/` as the hackathon's proof of
  unattended work, so they must be readable and must never contain a secret.
- `gitleaks` flags the string `ghp_secret123` in `test/git.test.ts` (two
  tests) as a GitHub token. It is fake, but the branch must scan clean.

## Scope

1. Event lines:
   - Add an optional event sink to the ledger: `openLedger` (or a separate
     setter) accepts `onEvent?: (e: LedgerEvent) => void`, called after each
     `recordEvent` insert with the stored row (id, ts_utc, type, item,
     attempt, step, detail).
   - Add `formatEventLine(e)` in a new `src/log-line.ts`:
     `2026-12-17T07:45:42Z test-b3b resumed item=4bf6795793 a=0 step=sonar_checked picked up again at step 7 of 8`.
     Leave out absent fields. `detail` is shown as plain text if it is a
     string, else as compact JSON cut to 300 characters. Seconds, no
     milliseconds.
   - Pass every line through `redact` (from `src/clients/http.ts`) with the
     GitHub and Sonar tokens before printing.
   - In `src/night.ts`, wire the sink to `console.log(formatEventLine(e))`.
     Also make sure the existing step events (step started/done, verdict,
     closeout) go through `recordEvent`, so a successful item prints at
     least: claimed, fixed, local_checks, pushed, pr_opened (with the PR
     number), sonar_checked, verdict (KEEP or REJECT and reason), closeout.
     If any of these are not events today, add them as events.
2. Test token: in `test/git.test.ts`, build the fake token so it does not
   look like a GitHub token (for example `"fake-token-" + "abc123"`). Keep
   every assertion the same.
3. Tests:
   - `formatEventLine`: string detail, object detail, long detail cut,
     missing fields left out.
   - Redaction: a line whose detail contains a token prints `[redacted]`.
   - The sink is called once per `recordEvent`, with the stored row.
   - Existing tests still pass.

## Must not

No new dependencies, no `git commit`, no change to step logic or verdicts.
Do not edit tests you did not write except the token string in
`test/git.test.ts`.

## Done when

    PATH=/usr/bin:$PATH npm run build
    PATH=/usr/bin:$PATH npm run typecheck
    PATH=/usr/bin:$PATH npm run lint
    PATH=/usr/bin:$PATH npm test

all exit 0, and `grep -rn "ghp_" test src` prints nothing.

Stop and report if blocked. Do not work around a failing check.
