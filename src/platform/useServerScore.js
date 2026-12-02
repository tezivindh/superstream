// Records whether the current server actually started playing (both
// platforms): a real video with a duration within 40 s = success, nothing =
// failure. Feeds src/utils/serverScore.js (smart server pick).
//
// Some servers play a placeholder clip (e.g. a ~10 min cartoon) when they
// don't have the title. When the runtime is known (expectedSecs), a video
// far shorter than it counts as a failure and "superstream:wrong-video" is
// fired so the player moves on to the next server.
import { useEffect } from "react";
import { isAndroid } from "./index";
import { StreamPlayer, onPlayerEvent } from "./nativePlayer";
import { recordServerResult } from "../utils/serverScore";

/** Duration (s) of the playing main video, 0 when there is none. */
async function videoDuration(wv) {
  try {
    if (isAndroid) {
      const p = await StreamPlayer.getProgress();
      return p?.duration > 90 ? p.duration : 0;
    }
    if (window.electron?.queryVideoProgress && wv?.getWebContentsId) {
      const p = await window.electron.queryVideoProgress(wv.getWebContentsId());
      if (p?.duration > 90) return p.duration;
    }
    const d = await wv?.executeJavaScript(
      "(()=>{const v=document.querySelector('video');return v?v.duration:0})()",
    );
    return d > 90 ? d : 0;
  } catch {
    return 0;
  }
}

export function useServerScore({ playing, source, titleKey, webviewRef, expectedSecs = 0 }) {
  useEffect(() => {
    if (!playing || !source) return;
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      recordServerResult(source, ok, titleKey);
    };
    const check = async (final) => {
      const d = await videoDuration(webviewRef?.current);
      if (!d) {
        if (final) finish(false);
        return;
      }
      // a live stream (Infinity) or a runtime we don't know: trust it
      const wrong = expectedSecs > 0 && isFinite(d) && d < expectedSecs * 0.6;
      if (wrong && !done) window.dispatchEvent(new Event("superstream:wrong-video"));
      finish(!wrong);
    };
    const poll = setInterval(() => check(false), 4000);
    const timeout = setTimeout(() => check(true), 40000);
    const offFail = isAndroid ? onPlayerEvent("sourceFailed", () => finish(false)) : () => {};
    return () => {
      clearInterval(poll);
      clearTimeout(timeout);
      offFail();
    };
  }, [playing, source, titleKey, webviewRef, expectedSecs]);
}
