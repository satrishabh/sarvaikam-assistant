#!/bin/zsh
# Sarvaikam one-command installer (Apple Silicon Macs).
#   git clone https://github.com/satrishabh/sarvaikam-assistant ~/sarvaikam && ~/sarvaikam/install.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

say() { print -P "%F{blue}==>%f $1"; }
die() { print -P "%F{red}✗%f $1"; exit 1; }

[[ "$(uname -s)" == "Darwin" && "$(uname -m)" == "arm64" ]] || die "Sarvaikam needs a Mac with Apple Silicon (M1 or newer)."
RAM_GB=$(( $(sysctl -n hw.memsize) / 1073741824 ))
(( RAM_GB >= 16 )) || print -P "%F{yellow}!%f Only ${RAM_GB} GB RAM: a smaller, less capable model will be chosen."

case "$ROOT" in
  "$HOME/Documents"*|"$HOME/Desktop"*|"$HOME/Downloads"*)
    die "Please clone outside Documents/Desktop/Downloads (macOS blocks login jobs there), e.g. ~/sarvaikam" ;;
esac

if ! command -v uv >/dev/null; then
  say "Installing uv (Python package manager) ..."
  curl -LsSf https://astral.sh/uv/install.sh | sh
  export PATH="$HOME/.local/bin:$PATH"
fi

say "Installing dependencies ..."
uv sync -q

say "Picking and downloading the best model for this Mac (several GB, resumable) ..."
uv run python -m pa.updater || die "Model download failed. Re-run ./install.sh to resume."

say "Scheduling weekly model updates and starting Sarvaikam at login ..."
scripts/install_schedule.sh --with-server

for i in {1..60}; do curl -s localhost:8765/api/status | grep -q '"loaded":true' && break; sleep 2; done
say "Done! Opening http://127.0.0.1:8765"
open http://127.0.0.1:8765
