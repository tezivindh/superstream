// Drop-in replacement for Electron's <webview> on the player pages.
//
// Desktop: renders the real <webview> with the same props, untouched.
// Android: renders a placeholder and drives the native full-screen
// StreamPlayer. The ref exposes the subset of the <webview> API the pages use
// (executeJavaScript, getWebContentsId, add/removeEventListener, src), so
// MoviePage / TVPage / TrailerModal keep their existing logic.
//
// Android: Back in the full-screen player calls onNativeClose(), returning to
// the details page (Netflix-style). Opening resumes from `getStartAt()`.
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { isAndroid } from "../platform";
import { StreamPlayer, onPlayerEvent } from "../platform/nativePlayer";

// <webview> event name -> native plugin event name
const EVENT_MAP = {
  "dom-ready": "domReady",
  "did-finish-load": "loadFinished",
  "did-fail-load": "loadFailed",
  "will-navigate": "willNavigate",
};

const AndroidPlayerView = forwardRef(function AndroidPlayerView(
  { src, useragent, onNativeClose, getStartAt, style },
  ref,
) {
  const listeners = useRef(new Map()); // fn -> unsubscribe
  const openUrl = useRef(null);
  const cbs = useRef({});
  cbs.current = { onNativeClose, getStartAt, useragent };

  const open = (url) => {
    openUrl.current = url;
    const startAt = Math.max(0, Math.floor(cbs.current.getStartAt?.() || 0));
    StreamPlayer.open({
      url,
      userAgent: cbs.current.useragent || null,
      startAt,
    }).catch((e) => console.error("[PlayerView] open failed", e));
  };

  const load = (url) => {
    if (!url || url === "about:blank") {
      if (openUrl.current) {
        openUrl.current = null;
        StreamPlayer.close().catch(() => {});
      }
      return;
    }
    if (openUrl.current === url) return;
    open(url);
  };

  useImperativeHandle(ref, () => ({
    get src() {
      return openUrl.current || "about:blank";
    },
    set src(url) {
      load(url);
    },
    getWebContentsId: () => 1,
    async executeJavaScript(js) {
      const { result } = await StreamPlayer.evaluate({ js });
      if (result == null || result === "null" || result === "undefined")
        return null;
      try {
        return JSON.parse(result);
      } catch {
        return result;
      }
    },
    addEventListener(name, fn) {
      const native = EVENT_MAP[name];
      if (!native || listeners.current.has(fn)) return;
      listeners.current.set(
        fn,
        onPlayerEvent(native, (d) => fn({ url: d?.url, ...d })),
      );
    },
    removeEventListener(_name, fn) {
      listeners.current.get(fn)?.();
      listeners.current.delete(fn);
    },
  }));

  useEffect(() => {
    load(src);
  }, [src]);

  // Back pressed inside the native player.
  useEffect(
    () =>
      // `d` = last {currentTime, duration} the player saw, for a final save
      onPlayerEvent("closed", (d) => {
        openUrl.current = null;
        cbs.current.onNativeClose?.(d);
      }),
    [],
  );

  useEffect(
    () => () => {
      for (const off of listeners.current.values()) off();
      listeners.current.clear();
      if (openUrl.current) StreamPlayer.close().catch(() => {});
      openUrl.current = null;
    },
    [],
  );

  return <div style={{ ...style, background: "#000" }} />;
});

const PlayerView = forwardRef(function PlayerView(
  { onNativeClose, getStartAt, ...props },
  ref,
) {
  if (isAndroid)
    return (
      <AndroidPlayerView
        ref={ref}
        onNativeClose={onNativeClose}
        getStartAt={getStartAt}
        {...props}
      />
    );
  return <webview ref={ref} {...props} />;
});

export default PlayerView;
