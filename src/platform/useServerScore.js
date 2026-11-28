// Records whether the current server actually started playing (both
// platforms): a real video with a duration within 40 s = success, nothing =
// failure. Feeds src/utils/serverScore.js (smart server pick).
import { useEffect } from "react";
import { isAndroid } from "./index";
import { StreamPlayer, onPlayerEvent } from "./nativePlayer";
import { recordServerResult } from "../utils/serverScore";

async function hasVideo(wv) {
  try {
    if (isAndroid) {
      const p = await StreamPlayer.getProgress();
      return p?.duration > 90;
    }
    if (window.electron?.queryVideoProgress && wv?.getWebContentsId) {
      const p = await window.electron.queryVideoProgress(wv.getWebContentsId());
      if (p?.duration > 90) return true;
    }
    const d = await wv?.executeJavaScript(
      "(()=>{const v=document.querySelector('video');return v?v.duration:0})()",
    );
    return d > 90;
  } catch {
    return false;
  }
}

export function useServerScore({ playing, source, titleKey, webviewRef }) {
  useEffect(() => {
    if (!playing || !source) return;
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      recordServerResult(source, ok, titleKey);
    };
    const poll = setInterval(async () => {
      if (await hasVideo(webviewRef?.current)) finish(true);
    }, 4000);
    const timeout = setTimeout(async () => finish(await hasVideo(webviewRef?.current)), 40000);
    const offFail = isAndroid ? onPlayerEvent("sourceFailed", () => finish(false)) : () => {};
    return () => {
      clearInterval(poll);
      clearTimeout(timeout);
      offFail();
    };
  }, [playing, source, titleKey, webviewRef]);
}
