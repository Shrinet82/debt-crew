#!/bin/sh
# Build helper: run one Tirion brief headlessly against this repo.
# Usage: scripts/run-tirion.sh <brief-name> [extra tirion args...]
# Example: scripts/run-tirion.sh 01-scaffold --allow-network=registry.npmjs.org
set -u
repo="$(cd "$(dirname "$0")/.." && pwd)"
name="$1"; shift
dir="$repo/docs/tirion-sessions"
PATH=/usr/bin:$PATH "$HOME/.local/bin/tirion" --cd "$repo" \
  --build-provider-profile claude-plan --build-base-model "${TIRION_MODEL:-claude-sonnet-5-5}" \
  --reasoning-effort medium \
  --access workspace --prompt-permission-mode auto-approve-ask \
  --timeout 1800 --max-model-requests 60 \
  --format result-json --result-file "$dir/$name.result.json" \
  --prompt "@$dir/$name.brief.md" "$@"
code=$?
echo "TIRION_EXIT=$code"
exit $code
