#!/bin/sh
result=""
prev=""
for a in "$@"; do
  if [ "$prev" = "--result-file" ]; then result="$a"; fi
  prev="$a"
done
[ -n "$result" ] || exit 3
sleep "${FAKE_TIRION_SLEEP:-0}"
: > "$result.args"
for a in "$@"; do printf '%s\n' "$a" >> "$result.args"; done
env | sed 's/=.*//' | sort > "$result.env"
if [ -z "${FAKE_TIRION_NO_RESULT:-}" ]; then
  status="${FAKE_TIRION_STATUS:-completed}"
  printf '{"outcome":{"status":"%s"},"exit_code":%s,"exit_classification":"%s","final_text":"ok","usage":{}}\n' \
    "$status" "${FAKE_TIRION_EXIT:-0}" "$status" > "$result"
fi
exit "${FAKE_TIRION_EXIT:-0}"
