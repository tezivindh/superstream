import { automatic, findSubs, label, loadSub, localSub } from "./playbackSubs";
// Android only: feeds the native Netflix-style player controls
// (android/.../player/PlayerOverlay.java) and reacts to what the user does there.
//
//  - setMeta: title, servers, episodes, next episode, skip timings
//  - events : next, pickSource, pickEpisode, sourceFailed (auto server fallback)
//
// On desktop every export here is a no-op / plain webview call.
import { useEffect, useRef } from "react";
import { isAndroid, isTV } from "./index";
import { StreamPlayer, onPlayerEvent } from "./nativePlayer";
import { storage } from "../utils/storage";

// Settings: play captured streams in the native player (default on)
export const NATIVE_PLAYER_KEY = "nativePlayer";
// { [sourceId]: { maxHeight, ts } } learned while playing
export const QUALITY_PROBE_KEY = "qualityProbe";

import { qualityBadge, rankServers, serverBadges } from "../utils/serverScore";
export { qualityBadge };

/** Seek the playing video. Android: straight to the frame that owns it. */
export function seekVideo(wv, t) {
  if (isAndroid) return StreamPlayer.command({ cmd: "seek", t }).catch(() => {});
  return wv
    ?.executeJavaScript(
      `(() => { const v = document.querySelector('video'); if (v) v.currentTime = ${Number(t) || 0}; })()`,
    )
    .catch(() => {});
}

export function seekVideoBy(wv, d) {
  if (isAndroid)
    return StreamPlayer.command({ cmd: "seekBy", d }).catch(() => {});
  return wv
    ?.executeJavaScript(
      `(() => { const v = document.querySelector('video'); if (v) v.currentTime = Math.max(0, Math.min(v.duration || 0, v.currentTime + ${Number(d) || 0})); })()`,
    )
    .catch(() => {});
}

/**
 * Save the position the native player reported when the user pressed Back
 * (the 5 s progress tick would otherwise lose the last few seconds).
 */
export function saveFinalProgress(
  p,
  { key, saveProgress, watchedThreshold, markWatched },
) {
  if (!key || !p || !(p.duration > 0) || !(p.currentTime >= 0)) return;
  const ct = p.currentTime;
  saveProgress?.(key, Math.min(100, Math.floor((ct / p.duration) * 100)));
  storage.set("dlTime_" + key, Math.floor(ct));
  if (p.duration - ct <= (watchedThreshold ?? 20)) markWatched?.(key);
}


/**
 * @param {object}   o
 * @param {boolean}  o.playing
 * @param {object}   o.meta          what the controls show (see PlayerOverlay)
 * @param {string}   o.contentKey    changes per movie/episode (resets fallback)
 * @param {string}   o.currentSource
 * @param {Array}    o.sources       [{id, label}] usable for this title
 * @param {Function} o.onPickSource  (id, {persist}) => void
 * @param {Function} [o.onNext]
 * @param {Function} [o.onPickEpisode] (episodeNumber) => void
 */
export function useNativePlayerControls({
  playing,
  meta,
  contentKey,
  currentSource,
  sources,
  onPickSource,
  onNext,
  onPickEpisode,
}) {
  const cb = useRef({});
  cb.current = { onPickSource, onNext, onPickEpisode, currentSource, sources };

  useEffect(() => {
    if (!isAndroid || !playing || !contentKey) return;
    let active=true;
    const toast = text => StreamPlayer.toast({text});
    const send = cmd => active && StreamPlayer.command(cmd);
    const manual = async () => {
      try {
        toast("Searching for subtitles…");
        const rows=await findSubs(contentKey);
        if (!active) return;
        const pick=await StreamPlayer.chooseCaption({rows:rows.map(label)});
        if (pick?.index != null) send(await loadSub(contentKey,rows[pick.index]));
      } catch(e) { if(active) toast(e.message); }
    };
    const local = async () => {
      try {
        const file=await StreamPlayer.openCaption();
        if (file?.data) send(localSub(Uint8Array.from(atob(file.data),c=>c.charCodeAt(0)),"External subtitles"));
      } catch(e) { if(active) toast(e.message); }
    };
    const off = onPlayerEvent("searchCaptions",manual);
    const offLocal = onPlayerEvent("openCaptions",local);
    const ready = onPlayerEvent("captionReady",()=>automatic(contentKey,send,()=>active).catch(e=>active && toast(e.message)));
    return () => { active=false; off(); offLocal(); ready(); };
  },[playing,contentKey,currentSource]);

  // Servers already tried for this title (auto-fallback never loops).
  const tried = useRef(new Set());
  useEffect(() => {
    tried.current = new Set();
  }, [contentKey]);

  // Servers get a 4K / 2K / HD badge once their stream has been seen.
  const fullMeta = {
    nativePlayer: storage.get(NATIVE_PLAYER_KEY) !== false,
    // built-in player preferences (Settings → Playback / Subtitles)
    defaultQuality: storage.get("defaultQuality") || "auto",
    subSize: storage.get("subSize") || "m",
    subColor: storage.get("subColor") || "white",
    subBackground: storage.get("subBackground") ?? true,
    subAuto: !!storage.get("subAuto"),
    subLang: storage.get("subtitleLang") || (navigator.language || "en").slice(0, 2),
    // preferred dub when a stream carries several audio languages ("" = stream default)
    audioLang: storage.get("audioLang") || "",
    // fill the screen like Netflix (phones); TVs are 16:9, fit there
    videoFill: storage.get("videoFill") ?? !isTV(),
    ...meta,
    sources: (() => {
      const b = serverBadges((meta?.sources || []).map((s) => s.id));
      return meta?.sources?.map((s) => ({ ...s, badge: b[s.id] }));
    })(),
  };
  const metaJson = JSON.stringify(fullMeta);
  useEffect(() => {
    if (!isAndroid || !playing) return;
    StreamPlayer.setMeta(JSON.parse(metaJson)).catch(() => {});
  }, [metaJson, playing]);

  useEffect(() => {
    if (!isAndroid) return;
    // A server whose address can't be built (e.g. it needs an IMDb ID that
    // didn't resolve) never opens, so the native watchdog never runs: if the
    // new page hasn't started loading 15 s after a switch, move on.
    let switchTimer = null;
    const clearSwitch = () => {
      clearTimeout(switchTimer);
      switchTimer = null;
    };
    const tryNextServer = (byUser) => {
      clearSwitch();
      const { currentSource: cur, sources: list = [] } = cb.current;
      tried.current.add(cur);
      const label = (id) => list.find((s) => s.id === id)?.label || id;
      const start = Math.max(0, list.findIndex((s) => s.id === cur));
      // try the servers that work best on this device first
      const ordered = rankServers([...list.slice(start + 1), ...list.slice(0, start)].map((s) => s.id))
        .map((id) => list.find((s) => s.id === id))
        .filter(Boolean);
      let next = ordered.find((s) => !tried.current.has(s.id));
      // asked for another round after everything failed: start over
      if (!next && byUser && ordered.length) {
        tried.current = new Set([cur]);
        next = ordered[0];
      }
      if (!next) {
        StreamPlayer.showMessage({
          text: "None of the servers could play this right now.",
        }).catch(() => {});
        return;
      }
      StreamPlayer.toast({
        text: byUser ? `Trying ${next.label}…` : `${label(cur)} isn't working. Trying ${next.label}…`,
      }).catch(() => {});
      // Temporary switch: the user's preferred server stays the default.
      cb.current.onPickSource?.(next.id, { persist: false });
      switchTimer = setTimeout(() => tryNextServer(false), 15000);
    };
    const wrong = () => tryNextServer(false);
    window.addEventListener("superstream:wrong-video", wrong);
    const offs = [
      () => window.removeEventListener("superstream:wrong-video", wrong),
      onPlayerEvent("domReady", clearSwitch),
      // pinch in the player: remember fill / fit (Settings → Playback → Video size)
      onPlayerEvent("videoFill", (d) => storage.set("videoFill", !!d?.fill)),
      onPlayerEvent("loadFinished", clearSwitch),
      onPlayerEvent("closed", clearSwitch),
      clearSwitch,
      onPlayerEvent("next", () => cb.current.onNext?.()),
      onPlayerEvent("pickSource", (d) => {
        tried.current = new Set();
        cb.current.onPickSource?.(d?.id, { persist: true });
      }),
      // Best resolution the current server's stream offers (quality probe)
      onPlayerEvent("streamInfo", (d) => {
        const h = Number(d?.maxHeight) || 0;
        const id = cb.current.currentSource;
        if (!h || !id) return;
        const probe = storage.get(QUALITY_PROBE_KEY) || {};
        probe[id] = { maxHeight: h, ts: Date.now() };
        storage.set(QUALITY_PROBE_KEY, probe);
      }),
      onPlayerEvent("pickEpisode", (d) => cb.current.onPickEpisode?.(d?.episode)),
      // automatic: the server didn't start in time / failed to load
      onPlayerEvent("sourceFailed", () => tryNextServer(false)),
      // the user pressed "Try another server" on the loading cover
      onPlayerEvent("nextSource", () => tryNextServer(true)),
    ];
    return () => offs.forEach((off) => off());
  }, []);
}
