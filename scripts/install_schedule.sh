#!/bin/zsh
# Installs macOS launchd jobs:
#   - model updater: every Sunday 03:00 (runs on next wake if the Mac was asleep)
#   - assistant server: starts at login and restarts if it crashes   (--with-server)
# Remove everything with: scripts/install_schedule.sh --uninstall
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
UV="$(command -v uv)"
LA="$HOME/Library/LaunchAgents"
UPD="com.sarvaikam.model-updater"
SRV="com.sarvaikam.server"
mkdir -p "$LA" "$ROOT/logs"

unload() { launchctl bootout "gui/$(id -u)/$1" 2>/dev/null || true; rm -f "$LA/$1.plist"; }

if [[ "${1:-}" == "--uninstall" ]]; then
  unload $UPD; unload $SRV; echo "Removed scheduled jobs."; exit 0
fi

unload $UPD
cat > "$LA/$UPD.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$UPD</string>
  <key>ProgramArguments</key><array>
    <string>$UV</string><string>run</string><string>--project</string><string>$ROOT</string>
    <string>python</string><string>-m</string><string>pa.updater</string>
  </array>
  <key>WorkingDirectory</key><string>$ROOT</string>
  <key>StartCalendarInterval</key><dict><key>Weekday</key><integer>0</integer><key>Hour</key><integer>3</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardOutPath</key><string>$ROOT/logs/updater.log</string>
  <key>StandardErrorPath</key><string>$ROOT/logs/updater.log</string>
  <key>LowPriorityIO</key><true/>
  <key>Nice</key><integer>10</integer>
</dict></plist>
PLIST
launchctl bootstrap "gui/$(id -u)" "$LA/$UPD.plist"
echo "✓ Weekly model updater scheduled (Sundays 03:00). Log: $ROOT/logs/updater.log"

if [[ "${1:-}" == "--with-server" ]]; then
  unload $SRV
  cat > "$LA/$SRV.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$SRV</string>
  <key>ProgramArguments</key><array>
    <string>$UV</string><string>run</string><string>--project</string><string>$ROOT</string>
    <string>python</string><string>-m</string><string>pa.server</string>
  </array>
  <key>WorkingDirectory</key><string>$ROOT</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardOutPath</key><string>$ROOT/logs/server.log</string>
  <key>StandardErrorPath</key><string>$ROOT/logs/server.log</string>
</dict></plist>
PLIST
  launchctl bootstrap "gui/$(id -u)" "$LA/$SRV.plist"
  echo "✓ Assistant starts at login: http://127.0.0.1:8765"
fi
