#!/bin/sh
dir=""
result=""
prompt=""
prev=""
for a in "$@"; do
  case "$prev" in
    --cd) dir="$a" ;;
    --result-file) result="$a" ;;
    --prompt) prompt="${a#@}" ;;
  esac
  prev="$a"
done
[ -n "$result" ] || exit 3
echo run >> "$result.calls"
file=$(sed -n 's/^File: `\(.*\)`$/\1/p' "$prompt" | head -1)
echo "// fixed" >> "$dir/$file"
printf '{"outcome":{"status":"completed"},"exit_code":0,"exit_classification":"success","final_text":"changed it","usage":{}}\n' > "$result"
exit 0
