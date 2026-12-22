# debt-crew

Debt Crew is a command-line program that runs overnight against a GitHub fork. It reads SonarQube issues, has a coding agent fix them one at a time in git worktrees, checks each fix with tests and SonarQube, and keeps a pull request open only for fixes that pass.

Status: under construction during the Night Shift hackathon

## Quick start

    git clone https://github.com/<you>/debt-crew.git ~/debt-crew
    cd ~/debt-crew
    npm ci
    npm run setup

Setup detects the target's default branch and package manager; override with `--branch`, `--install-cmd`, `--build-cmd`, `--test-cmd` or `--lint-cmd`.

| Step | What setup does |
| --- | --- |
| 1. Machine | Checks Node, git, gh, Tirion, bwrap, systemd, linger, the work dir and free disk. |
| 2. Questions | Asks for the target repo, Sonar project, night window, fixer settings and report mention. Saved answers become the defaults. |
| 3. Secrets | Reads tokens with hidden input and checks each one live. |
| 4. Write files | Writes the config and a `.env` with mode 0600, backing up the old one. |
| 5. Prepare | Builds the crew if needed, then clones the target and installs its dependencies. |
| 6. Dry run | Runs a short fake run and reports how many items it handled. |
| 7. systemd | Installs and enables the night timer, report timer and dashboard service. |
| 8. Finish | Prints the next window, the dashboard tunnel command and `npm run doctor`. |
