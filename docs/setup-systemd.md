# Running the crew under systemd

`npm run setup` does all of this for you (step 7 installs and enables the
night timer, the report timer and the dashboard service). Run
`npm run doctor` to check the result. The manual steps below are the
fallback.

## Install the user units

    scripts/install-units.sh

It copies `systemd/*.service` and `systemd/*.timer` to
`~/.config/systemd/user/`, reloads the user manager and prints the enable
commands. No sudo is needed. Enable the night timer with:

    systemctl --user enable --now debt-crew-night.timer

The report units are installed too, but enable
`debt-crew-report.timer` only once `dist/report-cli.js` exists. The dashboard
unit runs on port 8787; enable it with:

    systemctl --user enable --now debt-crew-dashboard.service

The self-improvement cycle (06:50 IST) is off unless `improve.enabled` is true in the config; then
setup enables it, or run:

    systemctl --user enable --now debt-crew-improve.timer

Build first (`npm run build`): the units run `dist/night.js`.

## Linger

So that user units run without a login session:

    sudo loginctl enable-linger "$USER"

## Keep the machine awake

These need sudo and are done by the author:

    sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target

and set `HandleLidSwitch=ignore` in `/etc/systemd/logind.conf`, then restart
logind (or reboot).

## Start a test run by hand

    systemd-run --user --unit debt-crew-test \
      -p WorkingDirectory=$HOME/debt-crew \
      -p EnvironmentFile=$HOME/debt-crew/.env \
      /usr/bin/node dist/night.js --config $HOME/.debt-crew-work/debt-crew.config.json \
      --run-id test-<name> --until HH:MM

Follow it with `journalctl --user -u debt-crew-test -f`.

## Run evidence

Every run writes `.nightshift/runs/<run-id>/events.jsonl` and `README.md` when
it exits. To publish one as a pull request:

    scripts/commit-runs.sh <run-id>

The working tree must be clean. The script runs `gitleaks` on the staged files
and stops on any finding.
