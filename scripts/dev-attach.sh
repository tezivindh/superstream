#!/bin/sh
# Dev helper: (re)start the app on the connected emulator and forward DevTools.
# Usage: sh scripts/dev-attach.sh [restart]
ADB="$LOCALAPPDATA/Android/Sdk/platform-tools/adb"
[ "$1" = "restart" ] && "$ADB" shell am force-stop app.superstream
"$ADB" shell am start -n app.superstream/.MainActivity >/dev/null 2>&1
for i in $(seq 1 30); do
  sleep 2
  PID=$("$ADB" shell pidof app.superstream | tr -d '\r')
  [ -z "$PID" ] && continue
  "$ADB" forward --remove-all
  "$ADB" forward tcp:9222 localabstract:webview_devtools_remote_$PID >/dev/null 2>&1
  curl -s -m 3 http://127.0.0.1:9222/json/list | grep -q localhost && { sleep 4; exit 0; }
done
echo "dev-attach: DevTools not reachable" >&2; exit 1
