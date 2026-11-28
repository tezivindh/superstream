// Keeps the local player in step with a Watch Together room.
//  - controller (host, or anyone when the host enables shared control):
//    sends play / pause / seek, plus a heartbeat so late joiners line up
//  - everyone: applies incoming state, seeking only when > 2 s off
//    (corrected for clock offset and network delay)
import { useEffect, useRef } from "react";
import { isAndroid } from "./index";
import { StreamPlayer } from "./nativePlayer";
import { wt } from "../utils/watchTogether";

const DRIFT_S = 2;
const HEARTBEAT_MS = 5000;

async function readProgress(wv, last) {
  try {
    if (isAndroid) {
      const p = await StreamPlayer.getProgress();
      return p && p.duration > 0 ? { t: p.currentTime, paused: !!p.paused } : null;
    }
    let p = null;
    if (window.electron?.queryVideoProgress && wv?.getWebContentsId) {
      p = await window.electron.queryVideoProgress(wv.getWebContentsId());
    }
    if (!p && wv?.executeJavaScript) {
      p = await wv.executeJavaScript(
        "(()=>{const v=document.querySelector('video');return v&&v.duration?{currentTime:v.currentTime,duration:v.duration,paused:v.paused}:null})()",
      );
    }
    if (p) return { t: p.currentTime, paused: !!p.paused };
    // Desktop frame query returns nothing while paused: keep the last time
    return last ? { t: last.t, paused: true } : null;
  } catch {
    return null;
  }
}

function control(wv, cmd) {
  if (isAndroid) return StreamPlayer.command(cmd).catch(() => {});
  const js =
    cmd.cmd === "seek"
      ? `v.currentTime=${Number(cmd.t) || 0}`
      : cmd.cmd === "play"
        ? "v.play()"
        : "v.pause()";
  return wv
    ?.executeJavaScript(`(()=>{const v=document.querySelector('video');if(v){${js}}})()`)
    .catch(() => {});
}

const toast = (text) => {
  if (isAndroid) StreamPlayer.toast({ text }).catch(() => {});
  window.dispatchEvent(new CustomEvent("superstream:wt-toast", { detail: text }));
};

/**
 * @param {boolean} playing   the player is open
 * @param {string}  contentKey movie_<id> / tv_<id>_s<S>e<E>
 * @param {object}  content   {title, type, id, season, episode}
 * @param {object}  webviewRef desktop <webview> ref (ignored on Android)
 */
export function useWatchSync({ playing, contentKey, content, webviewRef }) {
  const last = useRef(null);
  const lastSent = useRef(0);
  const suppressUntil = useRef(0);
  const pending = useRef(null);
  const contentJson = JSON.stringify(content || {});

  // Announce what the controller is watching
  useEffect(() => {
    if (!playing || !contentKey || !wt.get().code || !wt.canControl()) return;
    wt.sendContent({ key: contentKey, ...JSON.parse(contentJson) });
  }, [playing, contentKey, contentJson]);

  // Incoming state -> local player
  useEffect(() => {
    const apply = async (s) => {
      if (!s || s.key !== contentKey) return;
      if (!playing) {
        pending.current = s; // apply once this title starts playing
        return;
      }
      const wv = webviewRef?.current;
      const p = await readProgress(wv, last.current);
      if (!p) {
        pending.current = s;
        return;
      }
      const expected = s.time + (s.playing ? (wt.serverNow() - s.at) / 1000 : 0);
      suppressUntil.current = Date.now() + 2000;
      if (Math.abs(p.t - expected) > DRIFT_S) await control(wv, { cmd: "seek", t: expected });
      if (s.playing && p.paused) {
        await control(wv, { cmd: "play" });
        toast(`${s.by} pressed play`);
      } else if (!s.playing && !p.paused) {
        await control(wv, { cmd: "pause" });
        toast(`${s.by} paused`);
      }
      last.current = { t: expected, paused: !s.playing, at: Date.now() };
    };
    const off = wt.on("state", (s) => {
      pending.current = null;
      apply(s);
    });
    // a state that arrived before the video was ready
    const retry = setInterval(() => {
      if (pending.current && playing) apply(pending.current).then(() => (pending.current = null));
    }, 1500);
    return () => {
      off();
      clearInterval(retry);
    };
  }, [playing, contentKey, webviewRef]);

  // Local player -> room (controller only)
  useEffect(() => {
    if (!playing || !contentKey) return;
    last.current = null;
    const tick = setInterval(async () => {
      if (!wt.get().code) return;
      const p = await readProgress(webviewRef?.current, last.current);
      if (!p) return;
      const now = Date.now();
      const prev = last.current;
      last.current = { ...p, at: now };
      if (now < suppressUntil.current || !wt.canControl()) return;
      const expected = prev ? prev.t + (prev.paused ? 0 : (now - prev.at) / 1000) : p.t;
      const jumped = prev && Math.abs(p.t - expected) > 2.5;
      const toggled = prev && prev.paused !== p.paused;
      if (!prev || jumped || toggled || now - lastSent.current > HEARTBEAT_MS) {
        wt.sendState(!p.paused, p.t, contentKey);
        lastSent.current = now;
      }
    }, 1000);
    return () => clearInterval(tick);
  }, [playing, contentKey, webviewRef]);

  // Room events while watching
  useEffect(() => {
    if (!playing) return;
    const offs = [
      wt.on("presence", (m) => {
        if (m.joined) toast(`${m.joined} joined`);
        if (m.left) toast(`${m.left} left`);
      }),
      wt.on("react", (m) => m.from !== "You" && toast(`${m.from} ${m.emoji}`)),
      wt.on("chat", (m) => toast(`${m.from}: ${m.text}`)),
    ];
    return () => offs.forEach((o) => o());
  }, [playing]);
}
