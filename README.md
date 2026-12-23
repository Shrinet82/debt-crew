# Debt Crew

**Overnight agents that fix your SonarQube issues, and get better at it by learning from their own mistakes.**

While you sleep, Debt Crew picks issues from SonarQube, fixes them one at a time and proves each fix. In the morning you have a report and a list of small pull requests that passed everything. It never merges. That is your call.

- **Built with Tirion**, one brief at a time: 74 briefs, with their results, are in [docs/tirion-sessions](docs/tirion-sessions).
- **Runs on Omega.** The agents hand work to each other and save every step.
- **Checked by SonarQube.** [This repo's quality gate](https://sonarcloud.io/project/overview?id=Shrinet82_debt-crew) passes on `main`, and every fix has to pass its own.

## What happens in a night

| Agent | Job |
| --- | --- |
| Scout | Reads open issues from SonarQube and groups them into small jobs |
| Dispatcher | An Omega agent that decides the order |
| Fixer | Hands one job to Tirion, on its own branch, with a small limit on files and lines |
| Gatekeeper | Runs build, tests and lint, opens the pull request, waits for SonarQube, then keeps or rejects |
| Reporter | An Omega agent that writes the morning report, sent as a GitHub issue so it reaches your inbox |

A fix that hides a problem (`eslint-disable`, `NOSONAR`, `@ts-ignore`) is rejected. A fix that fails gets one more try, with the exact failure in front of it.

**Pull the plug at any moment.** Every step is saved in one SQLite file. Start it again and it continues from the step it stopped at, without repeating finished steps or opening a second pull request. In [this recorded test](runs/demo-plug-1) the crew is killed in the middle of a fix and picks up again at step 3 of 8.

## It learns from its own mistakes

After each night the crew works on itself, with nobody involved:

1. **It reads its rejected fixes** and what went wrong in each.
2. **It writes itself new instructions**, like a note for next time.
3. **It locks in a test plan**: the exact text, the exact issues and the pass mark, saved before the test starts. None of the test issues are ones it learned from.
4. **Old instructions against new ones**, on the same issues, through the same checks.
5. **It keeps the new ones only if they win.**

It can change those instructions and nothing else: not its tests, limits, checks or pass mark. The rules are in [docs/self-improvement-rules.md](docs/self-improvement-rules.md).

### What we have measured

| Question | In plain words | Evidence |
| --- | --- | --- |
| Does a second try help? | Out of 100 issues, 89 fixed instead of 82 | Replay of 124 real attempts on 36 issues. In the live benchmark, 15 of 32 failed fixes were rescued ([log](runs/test-bench-repair1)) |
| Do its own new instructions help? | 18 of 19 fixed, against 17 of 19 with the old ones. Too close to call, so the crew did not adopt them | First full cycle ([report](runs/improve-1/improve-report.md)) |
| Do written lessons from past failures help? | No gain in three tests, so they stay switched off | Self-improvement page of the dashboard |

The pass mark for the second try was set after its first benchmark was seen. The other two were set before any test.

**Why we expect it to improve with use.** In an earlier project, the author tested self-improving agents in a simulator on 8,578 real Firefox tickets. Learning from reviewed past work got 4 to 6 more tickets right out of every 100, on all five runs. Rewriting its own prompt added nothing there, and more reviewed examples helped most. No code from that project is used here.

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

You need Node 22.18 or newer, git and [Tirion](https://github.com/tirioncode/tirion) first. Omega is installed by `npm ci`.

## The dashboard

    npm run dashboard

Every run, fix and token, the self-improvement cycles, downloadable reports, and a chat that answers from the crew's own records. It is read-only and listens on localhost. For a server, open it through `ssh -L 8787:localhost:8787 <host>`.

## Run logs

| Log | What it is |
| --- | --- |
| **[night-2026-12-22](runs/night-2026-12-22)** | **The unattended run: 6 h 19 min on 23 December, 00:00 to 06:20 IST. 32 issues tried, 31 kept, no restart.** Set to wait 10 minutes between issues |
| [demo-plug-1](runs/demo-plug-1) | Pull the plug: killed in the middle of a fix, resumed, kept |
| [night-2026-12-18](runs/night-2026-12-18) | 6 h 01 min, unattended. 17 issues tried, 11 kept. The queue was empty after 35 minutes, so most of the night was spent waiting |
| [night-2026-12-21](runs/night-2026-12-21) | 23 tried, 19 kept. Stopped and restarted by the operator at the start, so not counted as unattended |
| [improve-1](runs/improve-1) | The first self-improvement cycle, start to finish |
| [improve-1-moment](runs/improve-1-moment) | The cycle after the 22 December run. One rejected fix, nothing to learn from it, so nothing changed |

Times are in UTC and IST on every line of `events.jsonl`.

## Tools used

- **Tirion** wrote the code in this repo, and fixes the issues at night.
- **Omega** (`@future-agi/omega-core`, `@future-agi/omega-memory`) runs the agents.
- **SonarQube Cloud** finds the issues and judges every fix.
- **Models:** Claude Opus 5.5, Sonnet 5.5 and Sonnet 5.6 inside Tirion while building. GPT-6-luna, then Kimi K3.1 on Amazon Bedrock, inside Tirion for the night fixes. Amazon Nova Lite and Nova Pro for the Omega agents.
- **Claude Code** wrote the briefs, reviewed the results, ran the checks and drafted this README.
- **huashu-motion** and **Remotion** for the demo video. The voice is synthetic, made with **ElevenLabs**.

## Done by hand

Things a person or an assistant changed outside a Tirion session, for the record:

- Settings on the server: the night window, models, issue filters, timers and the Bedrock profile.
- An old benchmark set of 16 issues was released so that the first cycle could learn from its failures.
- During the first cycle SonarQube stopped answering new highlight.js pull requests, so a helper closed and reopened the silent ones, the same way for both sides of the test.
- The pull-the-plug test was started and killed by hand, after the night run had ended.

## Limits

- Tested on two JavaScript projects, [highlight.js](https://github.com/Shrinet82/highlight.js) and [moment](https://github.com/Shrinet82/moment), mostly on a few kinds of issue.
- The self-improvement tests are small, so a modest gain can go unnoticed.

## License

MIT
