#!/bin/zsh
# Stops the twice-weekly schedule.
set -euo pipefail
LABEL="com.foooood.collector"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
echo "Schedule removed."
