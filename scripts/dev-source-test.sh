#!/bin/sh
# Dev helper: play a title with each source and report whether video plays.
# Usage: sh scripts/dev-source-test.sh "Inception" vidrift vidfast ...
ADB="$LOCALAPPDATA/Android/Sdk/platform-tools/adb"
cd "$(dirname "$0")/.."
TITLE="$1"; shift
for SRC in "$@"; do
  node scripts/cdp.mjs eval "localStorage.setItem('superstream_playerSource', JSON.stringify('$SRC'))" >/dev/null
  "$ADB" logcat -c
  node scripts/cdp.mjs eval "[...document.querySelectorAll('.sidebar .sidebar-btn')].find(b=>b.querySelector('.tooltip')?.textContent.match(/Home/i))?.click()" >/dev/null
  sleep 2
  R=$(node scripts/dev-open.mjs "$TITLE" play)
  sleep 35
  P=$(node scripts/cdp.mjs eval "window.electron.queryVideoProgress()" | tr -d '\n ')
  URL=$(curl -s http://127.0.0.1:9222/json/list | grep '"url"' | grep -v localhost | head -1 | sed 's/.*"url": "//; s/".*//' | cut -c1-60)
  BL=$("$ADB" logcat -d | grep -c "event blocked")
  M3=$("$ADB" logcat -d | grep -c "event m3u8")
  echo "$SRC | $R | page=$URL | progress=$P | blocked=$BL m3u8=$M3"
  "$ADB" shell input keyevent 4; sleep 2
  node scripts/cdp.mjs eval "document.querySelector('.android-resume .btn-ghost')?.click()" >/dev/null
  sleep 1
done
