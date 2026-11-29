#!/bin/bash
# Run by launchd once a month (~/Library/LaunchAgents/com.cencori.archive-logs.plist): moves old
# log rows from production onto this Mac with scripts/archive-logs.mjs, then says how it went.
# The connection string is kept in the login Keychain (service cencori-archive-database-url),
# added once by hand, and never written to a file or a log.

set -uo pipefail
OUT="$HOME/Cencori log archive"
LOG="$OUT/runs.log"
mkdir -p "$OUT"

notify() {
  /usr/bin/osascript -e "display notification \"$1\" with title \"Cencori log archive\"" >/dev/null 2>&1 || true
}

DATABASE_URL="$(/usr/bin/security find-generic-password -a "$USER" -s cencori-archive-database-url -w 2>/dev/null)"
if [ -z "$DATABASE_URL" ]; then
  echo "$(date '+%Y-%m-%d %H:%M') no connection string in the Keychain (cencori-archive-database-url)" >> "$LOG"
  notify "Not run: the database connection string is not in the Keychain."
  exit 1
fi
export DATABASE_URL

echo "=== $(date '+%Y-%m-%d %H:%M')" >> "$LOG"
cd "$HOME/cencori" || exit 1
if /opt/homebrew/bin/node scripts/archive-logs.mjs --delete >> "$LOG" 2>&1; then
  notify "$(tail -1 "$LOG")"
else
  notify "Stopped with an error; nothing unchecked was deleted. See runs.log in the archive folder."
  exit 1
fi
