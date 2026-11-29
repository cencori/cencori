#!/bin/bash
# Run by launchd once a month (~/Library/LaunchAgents/com.cencori.archive-logs.plist): moves old
# log rows from production onto this Mac with scripts/archive-logs.mjs, then says how it went.
# It goes through Cencori (the database is private to Brimble's network) with the archive's own
# token, kept in the login Keychain (service cencori-archive-token) and never written to a file
# or a log.

set -uo pipefail
OUT="$HOME/Cencori log archive"
LOG="$OUT/runs.log"
mkdir -p "$OUT"

notify() {
  /usr/bin/osascript -e "display notification \"$1\" with title \"Cencori log archive\"" >/dev/null 2>&1 || true
}

CENCORI_ARCHIVE_TOKEN="$(/usr/bin/security find-generic-password -a "$USER" -s cencori-archive-token -w 2>/dev/null)"
if [ -z "$CENCORI_ARCHIVE_TOKEN" ]; then
  echo "$(date '+%Y-%m-%d %H:%M') no archive token in the Keychain (cencori-archive-token)" >> "$LOG"
  notify "Not run: the archive token is not in the Keychain."
  exit 1
fi
export CENCORI_ARCHIVE_TOKEN

echo "=== $(date '+%Y-%m-%d %H:%M')" >> "$LOG"
cd "$HOME/cencori" || exit 1
if /opt/homebrew/bin/node scripts/archive-logs.mjs --delete >> "$LOG" 2>&1; then
  notify "$(tail -1 "$LOG")"
else
  notify "Stopped with an error; nothing unchecked was deleted. See runs.log in the archive folder."
  exit 1
fi
