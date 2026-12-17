# Brief 11: systemd units, run export and commit-runs

## Goal

Let a night start by itself under systemd (user units), and turn each run's
ledger events into files that can be committed to `runs/` as evidence.

## Context

- Read `AGENTS.md` first, then `src/night.ts`, `src/ledger/db.ts`
  (`listEvents`), `src/log-line.ts` (`redact` use), `.gitignore`,
  `.sonarcloud.properties`.
- Machine facts: Node is `/usr/bin/node`; Tirion is
  `/home/shrinet82/.local/bin/tirion`; the crew repo is `~/debt-crew`; the
  config used for real runs is `/home/shrinet82/.debt-crew-work/debt-crew.config.json`;
  user lingering is on; `flock` is `/usr/bin/flock`.
- Exit codes: 0 normal, 1 error, 75 lock held, 78 config error.

## Scope

1. **`src/runlog.ts`**: `exportRun(ledger, runId, dir, secrets)` writes
   `<dir>/events.jsonl`, one JSON object per event with `ts_utc`, `ts_ist`
   (ISO with `+05:30`), `run_id`, `type`, `item_id`, `attempt`, `step`,
   `detail`. Every line goes through `redact` with the secrets. Also writes
   `<dir>/README.md` with one line from the run kind: `night-` → "untouched
   qualifying run", `test-` → "test run", `chaos-` → "declared chaos run",
   `demo-` → "demo run".
2. **`night.ts`** calls `exportRun` into `<dataDir>/runs/<run-id>/` right
   before every exit (after `process_exited` is written), including error
   exits. A failure to export prints one line and does not change the exit
   code.
3. **`systemd/`** (user units, `%h` for the home directory):
   - `debt-crew-night.service`:
     ```text
     [Unit]
     Description=Debt Crew night run

     [Service]
     Type=simple
     WorkingDirectory=%h/debt-crew
     EnvironmentFile=%h/debt-crew/.env
     Environment=PATH=/usr/bin:/bin:%h/.local/bin
     ExecStart=/usr/bin/flock -n -E 75 -o %h/debt-crew/.nightshift/crew.lock /usr/bin/node dist/night.js --config %h/.debt-crew-work/debt-crew.config.json
     Restart=on-failure
     RestartSec=60
     RestartPreventExitStatus=75 78
     KillMode=control-group
     ```
   - `debt-crew-night.timer`: `OnCalendar=*-*-* 23:30:00 Asia/Kolkata`, no
     `Persistent=`, `WantedBy=timers.target`.
   - `debt-crew-report.service` (`Type=oneshot`, same environment,
     `ExecStart=/usr/bin/node dist/report-cli.js --config ...`) and
     `debt-crew-report.timer` (`OnCalendar=*-*-* 06:35:00 Asia/Kolkata`,
     `Persistent=true`). `dist/report-cli.js` does not exist yet; the
     report units are written now and enabled later.
4. **`scripts/install-units.sh`**: copies `systemd/*.service` and
   `systemd/*.timer` to `~/.config/systemd/user/`, runs
   `systemctl --user daemon-reload`, and prints (does not run) the
   `enable --now` commands. It needs no sudo.
5. **`scripts/commit-runs.sh <run-id>`**:
   1. copy `.nightshift/runs/<run-id>/` to `runs/<run-id>/`;
   2. `git switch -c runs/<run-id>` from the current `main`;
   3. `git add runs/<run-id>`; run `gitleaks git --staged --redact`; stop
      with exit 1 on any finding;
   4. commit "Add run log <run-id>", push the branch;
   5. `gh pr create --fill`, then `gh pr merge --auto --squash`.
   It refuses to run if the working tree has other changes. Use `set -eu`.
6. **`docs/setup-systemd.md`**: how to install the units; enable linger; the
   sleep and lid-switch settings the author must set with sudo
   (`sudo systemctl mask sleep.target suspend.target hibernate.target
   hybrid-sleep.target`; `HandleLidSwitch=ignore` in
   `/etc/systemd/logind.conf`); and how to start a test run by hand under
   systemd: `systemd-run --user --unit debt-crew-test -p
   WorkingDirectory=$HOME/debt-crew -p EnvironmentFile=$HOME/debt-crew/.env
   /usr/bin/node dist/night.js --config ... --run-id test-<name> --until HH:MM`.
7. Make sure `runs/` is excluded from SonarQube analysis
   (`sonar.exclusions` in `.sonarcloud.properties`, add `runs/**` if missing)
   and `.nightshift/` stays git-ignored.

## Tests

- `exportRun`: ISO times in both zones; a token inside `detail` comes out as
  `[redacted]`; the README line per kind.
- `night.ts`: after a fake run, `runs/<run-id>/events.jsonl` exists and has a
  `process_exited` line; after a config error exit it also exists.
- `bash -n` (syntax check) on both scripts, run from a test.
- Existing tests still pass.

## Must not

No new dependencies, no `git commit`, do not run `systemctl` or
`commit-runs.sh`. No change to the quality gate settings beyond excluding
`runs/**`.

## Done when

    PATH=/usr/bin:$PATH npm run build
    PATH=/usr/bin:$PATH npm run typecheck
    PATH=/usr/bin:$PATH npm run lint
    PATH=/usr/bin:$PATH npm test

all exit 0.

Stop and report if blocked. Do not work around a failing check.
