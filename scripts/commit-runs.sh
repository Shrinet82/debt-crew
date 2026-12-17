#!/usr/bin/env bash
set -eu

if [ $# -ne 1 ]; then
  echo "usage: $0 <run-id>" >&2
  exit 2
fi
run_id="$1"
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

if [ -n "$(git status --porcelain)" ]; then
  echo "working tree has other changes; refusing to run" >&2
  exit 1
fi

src=".nightshift/runs/$run_id"
if [ ! -d "$src" ]; then
  echo "no such run: $src" >&2
  exit 1
fi

mkdir -p runs
cp -r "$src" "runs/$run_id"
git switch -c "runs/$run_id" main
git add "runs/$run_id"
if ! gitleaks git --staged --redact; then
  echo "gitleaks reported findings; stopping" >&2
  exit 1
fi
git commit -m "Add run log $run_id"
git push -u origin "runs/$run_id"
gh pr create --fill
gh pr merge --auto --squash
