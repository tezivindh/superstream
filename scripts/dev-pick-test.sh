#!/bin/sh
# Dev helper: on an open details page, choose each source with the Android
# source button, press Center on the main Play/Resume button, wait, report
# playback, press Back. Usage: sh scripts/dev-pick-test.sh "VidSrc" "Vidfast" ...
ADB="$LOCALAPPDATA/Android/Sdk/platform-tools/adb"
cd "$(dirname "$0")/.."
for LABEL in "$@"; do
  "$ADB" logcat -c
  R=$(node scripts/cdp.mjs eval "(async()=>{const w=ms=>new Promise(r=>setTimeout(r,ms));
    const pick=[...document.querySelectorAll('.detail-actions button')].find(b=>b.innerText.trim().startsWith('⚙'));
    pick.click();await w(600);
    const o=[...document.querySelectorAll('.source-sheet__item')].find(o=>o.innerText.trim().startsWith('$LABEL'));
    if(!o){document.querySelector('.source-sheet__close')?.click();return 'no option'}
    o.click();await w(800);
    document.querySelector('.detail-actions .btn-primary').click();return 'ok'})()" | tr -d '"\n')
  sleep 50
  P=$(node scripts/cdp.mjs eval "window.electron.queryVideoProgress().then(p=>p?Math.round(p.currentTime)+'/'+Math.round(p.duration)+(p.paused?' paused':' playing'):'none')" | tr -d '"\n')
  URL=$(curl -s http://127.0.0.1:9222/json/list | grep '"url"' | grep -v localhost | head -1 | sed 's/.*"url": "//; s/".*//' | cut -c1-45)
  BL=$("$ADB" logcat -d | grep -c "event blocked")
  echo "$LABEL | $R | video=$P | page=$URL | blocked=$BL"
  "$ADB" shell input keyevent 4; sleep 3
done
