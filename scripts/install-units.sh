#!/usr/bin/env bash
set -eu

here="$(cd "$(dirname "$0")/.." && pwd)"
dest="$HOME/.config/systemd/user"
mkdir -p "$dest"
cp "$here"/systemd/*.service "$here"/systemd/*.timer "$dest/"
systemctl --user daemon-reload

echo "Units installed in $dest. To enable them, run:"
echo "  systemctl --user enable --now debt-crew-night.timer"
echo "  systemctl --user enable --now debt-crew-report.timer   # once dist/report-cli.js exists"
