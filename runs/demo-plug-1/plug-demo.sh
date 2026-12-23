#!/usr/bin/env bash
# Pull-the-plug test. Starts one real fix, force-kills the crew while the fix is being written, starts it again.
cd ~/debt-crew || exit 1
set -a; . ./.env; set +a
export PATH=/usr/bin:/bin:$HOME/.local/bin TZ=Asia/Kolkata
RUN=${1:?run id}; LOG=$HOME/plug-demo/$RUN.txt; : > "$LOG"
CMD="node dist/night.js --config ~/.debt-crew-work/debt-crew.config.json --run-id $RUN --max-items 1"
say() { printf '\n\033[1m$ %s\033[0m\n' "$1"; sleep 1; }
crew() { flock -n -E 75 -o .nightshift/crew.lock node dist/night.js --config ~/.debt-crew-work/debt-crew.config.json --run-id "$RUN" --max-items 1; }
date
say "$CMD"
setsid bash -c "$(declare -f crew); RUN=$RUN crew" > >(tee -a "$LOG") 2>&1 &
for _ in $(seq 1 900); do grep -q memory_retrieved "$LOG" && break; sleep .1; done
sleep 2
say "pkill -9 -f 'dist/night.js|bin/tirion'"
pkill -9 -f 'dist/night.js|bin/tirion'; sleep 1
say "pgrep -fc 'dist/night.js|bin/tirion'"
pgrep -fc 'dist/night.js|bin/tirion'
sleep 3; date
say "$CMD"
crew 2>&1 | tee -a "$LOG"
echo "exit code ${PIPESTATUS[0]}"; date
