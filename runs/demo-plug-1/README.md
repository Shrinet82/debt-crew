# Pull the plug

23 December 2026, 08:17 IST. One real fix, killed on purpose with `kill -9` while it was being written, then started again with the same command.

- 08:17:20 the issue is claimed and its branch is ready. The crew is killed during step 3 of 8.
- 08:17:31 started again: `resumed ... picked up again at step 3 of 8`, and the finished steps are logged as `skipped_done`.
- 08:20:11 SonarQube passes and the verdict is KEEP: [pull request 38](https://github.com/Shrinet82/moment/pull/38).

Replay the terminal: `scriptreplay --log-timing terminal.timing --log-out terminal.out`. The script that ran it is `plug-demo.sh`. This run was started by hand and is not part of the night run.
