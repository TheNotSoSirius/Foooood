#!/bin/zsh
# Runs the collector twice a week (Monday and Thursday, 5:00 am) with macOS launchd.
# If the Mac is asleep at 5 am, launchd runs it the next time the Mac wakes.
set -euo pipefail

DIR="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="com.foooood.collector"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOGDIR="$HOME/Library/Logs/Foooood"
NODE="$(command -v node || true)"
if [[ -z "$NODE" ]]; then
  echo "node isn't on your PATH. Install Node.js first (https://nodejs.org), then run this again." >&2
  exit 1
fi
NODE_DIR="$(dirname "$NODE")"

mkdir -p "$HOME/Library/LaunchAgents" "$LOGDIR"
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/zsh</string>
    <string>-c</string>
    <string>cd "$DIR" &amp;&amp; npm start --silent</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$NODE_DIR:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>StartCalendarInterval</key>
  <array>
    <dict><key>Weekday</key><integer>1</integer><key>Hour</key><integer>5</integer><key>Minute</key><integer>0</integer></dict>
    <dict><key>Weekday</key><integer>4</integer><key>Hour</key><integer>5</integer><key>Minute</key><integer>0</integer></dict>
  </array>
  <key>StandardOutPath</key><string>$LOGDIR/collector.log</string>
  <key>StandardErrorPath</key><string>$LOGDIR/collector.log</string>
  <key>ProcessType</key><string>Background</string>
</dict>
</plist>
PLIST

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Scheduled: Mondays and Thursdays at 5:00 am."
echo "Log: $LOGDIR/collector.log"
echo "Run it now:  launchctl kickstart gui/$(id -u)/$LABEL"
