import {automatic,findSubs,label as subtitleLabel,loadSub,localSub} from "../platform/playbackSubs";
// Superstream's own player controls on Windows, drawn over the embed
// <webview>. The embed page itself is stripped down to its bare <video>
// (src/shared/embed/embed-takeover.js, injected by src/ipc/embedControl.js),
// so this is the only player UI the user sees:
//  - loading cover (backdrop, title, "Loading · <server>", Change server,
//    Back) until the video plays; auto-tries the next ranked server after
//    ~12 s; after 3 failures: Try another server / Use the site's player / Back
//  - control bar: play, ±10 s, volume, time, seek, next episode, subtitles,
//    speed, servers, fullscreen; auto-hides after 3 s idle
//  - keyboard: Space/K, ←/→, ↑/↓, F, M
// "Use the site's player" turns the takeover off for this playback session.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { rankServers, serverBadges } from "../utils/serverScore";

const POLL_MS = 500;
const HIDE_MS = 3000;
const LOAD_TIMEOUT_MS = 12000; // after the page finished loading
const HARD_TIMEOUT_MS = 30000; // page never finishes loading
const MAX_AUTO_TRIES = 3;
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

// Netflix-style resolution class (widescreen 1920x800 is 1080p), same
// buckets as the embed script and the Android player.
const qualityClass = (w, h) => {
  const eff = Math.max(h || 0, Math.round(((w || 0) * 9) / 16));
  if (!eff) return 0;
  return eff >= 1800 ? 2160 : eff >= 1300 ? 1440 : eff >= 950 ? 1080 : eff >= 650 ? 720
    : eff >= 420 ? 480 : eff >= 300 ? 360 : h || 0;
};
/** "Full HD (1080p)" / "1080p" → "1080p"; 2160 → "4K", 1440 → "2K". */
const shortQuality = (label) => {
  const m = /(\d{3,4})p/i.exec(String(label));
  const h = m ? +m[1] : 0;
  return h >= 2160 ? "4K" : h >= 1440 ? "2K" : h ? `${h}p` : String(label);
};

const fmt = (s) => {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60),
    sec = s % 60;
  const p = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(sec)}` : `${m}:${p(sec)}`;
};

const Svg = ({ children, size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    {children}
  </svg>
);
const IcPlay = () => <Svg size={28}><path d="M8 5.14v13.72a1 1 0 0 0 1.5.86l11-6.86a1 1 0 0 0 0-1.72l-11-6.86A1 1 0 0 0 8 5.14z" /></Svg>;
const IcPause = () => <Svg size={28}><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" /></Svg>;
const IcBack10 = () => (
  <Svg>
    <path d="M12 5V2L7 6l5 4V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z" />
    <text x="12" y="16.5" fontSize="7" textAnchor="middle" fontWeight="700">10</text>
  </Svg>
);
const IcFwd10 = () => (
  <Svg>
    <path d="M12 5V2l5 4-5 4V7a6 6 0 1 0 6 6h2a8 8 0 1 1-8-8z" />
    <text x="12" y="16.5" fontSize="7" textAnchor="middle" fontWeight="700">10</text>
  </Svg>
);
const IcVol = ({ muted }) => (
  <Svg>
    <path d="M4 9v6h4l5 4V5L8 9H4z" />
    {muted ? (
      <path d="M16 9.5l1.5-1.5L20 10.5 22.5 8 24 9.5 21.5 12 24 14.5 22.5 16 20 13.5 17.5 16 16 14.5 18.5 12z" transform="translate(-2 0)" />
    ) : (
      <path d="M15.5 8.5a5 5 0 0 1 0 7l-1.4-1.4a3 3 0 0 0 0-4.2zM18.3 5.7a9 9 0 0 1 0 12.6l-1.4-1.4a7 7 0 0 0 0-9.8z" />
    )}
  </Svg>
);
const IcNext = () => <Svg><path d="M5 5.5v13l9.5-6.5zM16 5h2.5v14H16z" /></Svg>;
const IcSubs = () => (
  <Svg>
    <path d="M3 5h18a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm1 2v10h16V7zm2 6h5v2H6zm7 0h5v2h-5zM6 10h3v2H6zm5 0h7v2h-7z" />
  </Svg>
);
const IcQuality = () => <Svg><path d="M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zm0 2v10h16V7H4zm2 2h2v2h2V9h2v6h-2v-2H8v2H6V9zm8 0h3a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-1v1h-2v-1h0a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1zm1 2v2h1v-2h-1z" /></Svg>;
const IcSpeed = () => <Svg><path d="M12 4a9 9 0 0 0-7.8 13.5l1.7-1A7 7 0 1 1 19 12h2a9 9 0 0 0-9-8zm4.2 3.4l-5 5.2a1.6 1.6 0 1 0 2.3 2.2l4.1-6.2z" /></Svg>;
const IcServer = () => <Svg><path d="M4 4h16v6H4zm0 10h16v6H4zm3-8v2h2V6zm0 10v2h2v-2z" /></Svg>;
const IcFull = ({ on }) =>
  on ? (
    <Svg><path d="M9 4H7v3H4v2h5zm6 0h2v3h3v2h-5zM4 15h5v5H7v-3H4zm11 0h5v2h-3v3h-2z" /></Svg>
  ) : (
    <Svg><path d="M4 4h5v2H6v3H4zm11 0h5v5h-2V6h-3zM4 15h2v3h3v2H4zm14 0h2v5h-5v-2h3z" /></Svg>
  );
const IcArrowBack = () => <Svg><path d="M20 11H7.8l5.6-5.6L12 4l-8 8 8 8 1.4-1.4L7.8 13H20z" /></Svg>;

export default function DesktopPlayerControls({
  webviewRef,
  active, // player shown on this page (desktop, not popped out)
  loading, // embed page still loading
  loadKey, // changes per server / url
  contentKey, // changes per title / episode
  title,
  subtitle,
  backdrop,
  sources, // [{id, label, tag?, note?}]
  currentSource,
  onPickSource, // (id, {persist}) => void
  onNext, // optional: next episode
  nextLabel,
  onBack, // leave the player
  fullscreen,
  onToggleFullscreen,
  error, // page-level error (id lookup / HiAnime) -> cover shows it
  extras, // extra top-right buttons (blocked ads, pop-out, download…)
}) {
  const { t } = useTranslation();
  const [st, setSt] = useState(null); // video state from the embed
  const [started, setStarted] = useState(false);
  const [failed, setFailed] = useState(false);
  const [siteMode, setSiteMode] = useState(false);
  const [shown, setShown] = useState(true);
  const [menu, setMenu] = useState(null); // "servers" | "speed" | "subs" | null
  const [slowHint, setSlowHint] = useState(false);
  const [toast, setToast] = useState(null);
  const [scrub, setScrub] = useState(null);
  const hideTimer = useRef(null);
  const tried = useRef(new Set());
  const autoTries = useRef(0);
  const loadStart = useRef(Date.now());
  const lastAuto = useRef(0);
  const cbs = useRef({});
  cbs.current = { onPickSource, currentSource, sources, onToggleFullscreen, onBack };

  const wcId = () => {
    try {
      return webviewRef.current?.getWebContentsId?.();
    } catch {
      return null;
    }
  };

  const label = useCallback(
    (id) => sources?.find((s) => s.id === id)?.label || id,
    [sources],
  );

  const toastTimer = useRef(null);
  const flash = (text) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3500);
  };

  // ── reset per title / per server ─────────────────────────────────────────
  useEffect(() => {
    tried.current = new Set();
    autoTries.current = 0;
    setSiteMode(false);
  }, [contentKey]);

  useEffect(() => {
    setStarted(false);
    setFailed(false);
    setSlowHint(false);
    setSt(null);
    setMenu(null);
    loadStart.current = Date.now();
    lastAuto.current = 0;
  }, [loadKey]);

  // ── poll the embed's video ───────────────────────────────────────────────
  useEffect(() => {
    if (!active || !window.electron?.embedState) return;
    let alive = true;
    const poll = async () => {
      const id = wcId();
      if (!id) return;
      const now = Date.now();
      const since = now - loadStart.current;
      const autostart = !siteMode && since > 2500 && since < 20000 && now - lastAuto.current > 3000;
      if (autostart) lastAuto.current = now;
      let s = null;
      try {
        s = await window.electron.embedState({ id, off: siteMode, autostart });
      } catch {}
      if (!alive) return;
      setSt(s);
      if (s && (s.dur >= 90 || s.live) && (s.ct > 0.3 || !s.paused)) setStarted(true);
    };
    poll();
    const iv = setInterval(poll, POLL_MS);
    return () => {
      alive = false;
      clearInterval(iv);
    };
  }, [active, siteMode, loadKey]);

  // ── loading timeout → next ranked server ─────────────────────────────────
  const tryNext = useCallback(
    (auto) => {
      const { currentSource: cur, sources: list = [], onPickSource: pick } = cbs.current;
      tried.current.add(cur);
      const ids = list.filter((s) => !s.async).map((s) => s.id);
      const next = rankServers(ids).find((id) => !tried.current.has(id));
      if (!next || (auto && autoTries.current >= MAX_AUTO_TRIES)) {
        setFailed(true);
        return;
      }
      if (auto) autoTries.current += 1;
      flash(
        t("player.tryingNext", "{{a}} isn't working. Trying {{b}}…", {
          a: label(cur),
          b: label(next),
        }),
      );
      pick?.(next, { persist: false });
    },
    [label, t],
  );

  // the server played a placeholder clip instead of this title
  useEffect(() => {
    if (!active) return;
    const h = () => tryNext(true);
    window.addEventListener("superstream:wrong-video", h);
    return () => window.removeEventListener("superstream:wrong-video", h);
  }, [active, tryNext]);

  useEffect(() => {
    if (!active || started || failed || siteMode || error) return;
    const ms = loading ? HARD_TIMEOUT_MS : LOAD_TIMEOUT_MS;
    const hint = setTimeout(() => setSlowHint(true), 8000);
    const id = setTimeout(() => tryNext(true), ms);
    return () => {
      clearTimeout(id);
      clearTimeout(hint);
    };
  }, [active, started, failed, siteMode, loading, loadKey, error, tryNext]);

  // ── commands ─────────────────────────────────────────────────────────────
  const send = useCallback((cmd) => {
    const id = wcId();
    if (!id) return;
    window.electron?.embedCommand?.({ id, cmd }).catch(() => {});
    // optimistic UI
    setSt((s) => {
      if (!s) return s;
      switch (cmd.cmd) {
        case "toggle":
          return { ...s, paused: !s.paused };
        case "play":
          return { ...s, paused: false };
        case "pause":
          return { ...s, paused: true };
        case "seek":
          return { ...s, ct: cmd.t };
        case "seekBy":
          return { ...s, ct: Math.max(0, Math.min(s.dur || 0, s.ct + cmd.d)) };
        case "volume":
          return { ...s, vol: cmd.v, muted: cmd.v > 0 ? false : s.muted };
        case "mute":
          return { ...s, muted: cmd.on };
        case "rate":
          return { ...s, rate: cmd.r };
        default:
          return s;
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── auto-hide ────────────────────────────────────────────────────────────
  const poke = useCallback(() => {
    setShown(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setShown(false), HIDE_MS);
  }, []);
  useEffect(() => () => clearTimeout(hideTimer.current), []);
  const paused = st?.paused ?? true;
  const visible = shown || paused || !!menu;

  // ── keyboard ─────────────────────────────────────────────────────────────
  const stRef = useRef(st);
  stRef.current = st;
  useEffect(() => {
    if (!active || !started || siteMode) return;
    const onKey = (e) => {
      if (e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented) return;
      const tEl = e.target;
      if (tEl?.closest?.("input,textarea,select,[contenteditable='true']")) return;
      const s = stRef.current;
      const k = e.key;
      let handled = true;
      if (k === " " || k === "k" || k === "K") {
        // Space on a focused button presses that button
        if (k === " " && tEl?.closest?.("button,a,[role='button']")) return;
        send({ cmd: "toggle" });
      } else if (k === "ArrowLeft") send({ cmd: "seekBy", d: -10 });
      else if (k === "ArrowRight") send({ cmd: "seekBy", d: 10 });
      else if (k === "ArrowUp") send({ cmd: "volume", v: Math.min(1, (s?.vol ?? 1) + 0.1) });
      else if (k === "ArrowDown") send({ cmd: "volume", v: Math.max(0, (s?.vol ?? 1) - 0.1) });
      else if (k === "f" || k === "F") cbs.current.onToggleFullscreen?.();
      else if (k === "m" || k === "M") send({ cmd: "mute", on: !s?.muted });
      else handled = false;
      if (handled) {
        e.preventDefault();
        poke();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, started, siteMode, send, poke]);

  const useSitePlayer = () => {
    setSiteMode(true);
    setFailed(false);
    setMenu(null);
    flash(t("player.sitePlayerOn", "Using the site's player (ads possible)"));
  };

  const badges = useMemo(
    () => serverBadges((sources || []).filter((s) => !s.async).map((s) => s.id)),
    // recomputed when the menu opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sources, menu],
  );

  const [matches, setMatches] = useState([]);
  const [message, setMessage] = useState("");
  useEffect(() => {
    let live = true;
    setMatches([]);
    setMessage("");
    if (started && active) automatic(contentKey,send,()=>live).catch(e => live && flash(e.message));
    return () => { live = false; };
  }, [started,active,contentKey,loadKey]);

  async function selectCaption(action) {
    setMessage("Loading subtitles…");
    try {
      send(await action());
      setMessage("");
      setMenu(null);
    } catch(e) { setMessage(e.message); }
  }

  if (!active) return null;

  const coverShown = !siteMode && (!started || failed || !!error);
  const dur = st?.dur || 0;
  const ct = scrub ?? st?.ct ?? 0;
  const buffered = st?.buf || 0;
  const vol = st?.muted ? 0 : (st?.vol ?? 1);

  const serverList = (
    <div className="dpc-menu dpc-menu--servers" role="menu" onClick={(e) => e.stopPropagation()}>
      <div className="dpc-menu-head">{t("player.servers", "Servers")}</div>
      <div className="dpc-menu-list">
        {(sources || []).map((s) => (
          <button
            key={s.id}
            role="menuitemradio"
            aria-checked={s.id === currentSource}
            className={`dpc-menu-item${s.id === currentSource ? " is-on" : ""}`}
            onClick={() => {
              setMenu(null);
              if (s.id !== currentSource) {
                tried.current = new Set();
                autoTries.current = 0;
                onPickSource?.(s.id, { persist: true });
              }
            }}
          >
            <span className="dpc-check">{s.id === currentSource ? "✓" : ""}</span>
            <span className="dpc-menu-label">{s.label}</span>
            {s.tag && <span className="dpc-badge dpc-badge--tag">{s.tag}</span>}
            {badges[s.id] && <span className="dpc-badge">{badges[s.id]}</span>}
            {tried.current.has(s.id) && s.id !== currentSource && (
              <span className="dpc-badge dpc-badge--fail">{t("player.didntPlay", "Didn't play")}</span>
            )}
          </button>
        ))}
      </div>
      {!siteMode ? (
        <button className="dpc-menu-foot" onClick={useSitePlayer}>
          {t("player.useSitePlayer", "Use the site's player")}
          <span>{t("player.adsPossible", "ads possible")}</span>
        </button>
      ) : (
        <button
          className="dpc-menu-foot"
          onClick={() => {
            setSiteMode(false);
            setMenu(null);
          }}
        >
          {t("player.useSuperstreamControls", "Back to Superstream controls")}
        </button>
      )}
    </div>
  );

  return (
    <>
      {/* ── loading / error cover ─────────────────────────────────────── */}
      {coverShown && (
        <div className="dpc-cover" onClick={() => setMenu(null)}>
          {backdrop && <img className="dpc-cover-bg" src={backdrop} alt="" />}
          <div className="dpc-cover-shade" />
          <button className="dpc-cover-back" onClick={onBack} aria-label={t("player.back", "Back")}>
            <IcArrowBack />
          </button>
          <div className="dpc-cover-body">
            <div className="dpc-cover-title">{title}</div>
            {subtitle && <div className="dpc-cover-sub">{subtitle}</div>}
            {error || failed ? (
              <>
                <p className="dpc-cover-msg">
                  {error ||
                    t("player.noServerPlayed", "{{a}} couldn't play this. Try another server or the site's own player.", {
                      a: label(currentSource),
                    })}
                </p>
                <div className="dpc-cover-actions">
                  <button
                    className="nf-btn nf-btn-play"
                    onClick={() => {
                      setFailed(false);
                      autoTries.current = 0;
                      tryNext(false);
                    }}
                  >
                    {t("player.tryAnother", "Try another server")}
                  </button>
                  {!error && (
                    <button className="nf-btn nf-btn-info" onClick={useSitePlayer}>
                      {t("player.useSitePlayer", "Use the site's player")}
                    </button>
                  )}
                  <button className="nf-btn nf-btn-info" onClick={() => setMenu(menu === "servers" ? null : "servers")}>
                    {t("player.changeServer", "Change server")}
                  </button>
                  <button className="nf-btn nf-btn-info" onClick={onBack}>
                    {t("player.back", "Back")}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="dpc-cover-status">
                  <span className="spinner dpc-spinner" />
                  {t("player.loadingFrom", "Loading · {{server}}", { server: label(currentSource) })}
                </div>
                <div className="dpc-cover-actions">
                  <button className="nf-btn nf-btn-info" onClick={(e) => (e.stopPropagation(), setMenu(menu === "servers" ? null : "servers"))}>
                    {t("player.changeServer", "Change server")}
                  </button>
                  <button className="nf-btn nf-btn-info" onClick={onBack}>
                    {t("player.back", "Back")}
                  </button>
                </div>
                {slowHint && (
                  <button className="dpc-cover-link" onClick={useSitePlayer}>
                    {t("player.slowHint", "Taking long? Use the site's player")}
                  </button>
                )}
              </>
            )}
          </div>
          {menu === "servers" && <div className="dpc-cover-menu">{serverList}</div>}
        </div>
      )}

      {/* ── controls (video playing, takeover on) ─────────────────────── */}
      {!coverShown && !siteMode && (
        <div
          className={`dpc${visible ? " is-shown" : ""}`}
          onMouseMove={poke}
          onMouseLeave={() => !paused && !menu && setShown(false)}
        >
          {/* click / double-click on the picture */}
          <div
            className="dpc-catcher"
            onClick={() => {
              if (menu) return setMenu(null);
              send({ cmd: "toggle" });
              poke();
            }}
            onDoubleClick={() => onToggleFullscreen?.()}
          />
          {st?.waiting && <span className="spinner dpc-buffering" aria-label="Buffering" />}

          <div className="dpc-top">
            <div className="dpc-titles">
              <div className="dpc-title">{title}</div>
              {subtitle && <div className="dpc-sub">{subtitle}</div>}
            </div>
            <div className="dpc-extras">{extras}</div>
          </div>

          <div className="dpc-bottom" onClick={(e) => e.stopPropagation()}>
            <div className="dpc-seek">
              <div className="dpc-seek-track">
                <div className="dpc-seek-buf" style={{ width: dur ? `${(Math.max(buffered, ct) / dur) * 100}%` : 0 }} />
                <div className="dpc-seek-fill" style={{ width: dur ? `${(ct / dur) * 100}%` : 0 }} />
              </div>
              <input
                type="range"
                min={0}
                max={dur || 0}
                step={1}
                value={Math.min(ct, dur || 0)}
                disabled={!dur}
                aria-label={t("player.seek", "Seek")}
                onChange={(e) => setScrub(+e.target.value)}
                onPointerUp={() => {
                  if (scrub != null) send({ cmd: "seek", t: scrub });
                  setScrub(null);
                }}
                onKeyUp={() => {
                  if (scrub != null) send({ cmd: "seek", t: scrub });
                  setScrub(null);
                }}
              />
            </div>
            <div className="dpc-row">
              <button className="dpc-btn dpc-btn--play" onClick={() => send({ cmd: "toggle" })} aria-label={paused ? t("player.play", "Play") : t("player.pause", "Pause")}>
                {paused ? <IcPlay /> : <IcPause />}
              </button>
              <button className="dpc-btn" onClick={() => send({ cmd: "seekBy", d: -10 })} aria-label={t("player.back10", "Back 10 seconds")}>
                <IcBack10 />
              </button>
              <button className="dpc-btn" onClick={() => send({ cmd: "seekBy", d: 10 })} aria-label={t("player.fwd10", "Forward 10 seconds")}>
                <IcFwd10 />
              </button>
              <div className="dpc-vol">
                <button className="dpc-btn" onClick={() => send({ cmd: "mute", on: !st?.muted })} aria-label={t("player.mute", "Mute")}>
                  <IcVol muted={vol === 0} />
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={vol}
                  aria-label={t("player.volume", "Volume")}
                  onChange={(e) => send({ cmd: "volume", v: +e.target.value })}
                />
              </div>
              <span className="dpc-time">
                {st?.live ? t("player.live", "Live") : `${fmt(ct)} / ${fmt(dur)}`}
              </span>
              <span className="dpc-spacer" />
              {onNext && (
                <button className="dpc-btn dpc-btn--text" onClick={onNext} title={nextLabel}>
                  <IcNext />
                  <span>{t("player.nextEpisode", "Next episode")}</span>
                </button>
              )}
              {/* Audio & Subtitles, Netflix style: two columns, picks apply at once */}
              <div className="dpc-pop">
                <button
                  className="dpc-btn"
                  onClick={() => setMenu(menu === "subs" ? null : "subs")}
                  aria-label={t("player.audioSubs", "Audio & Subtitles")}
                  title={t("player.audioSubs", "Audio & Subtitles")}
                >
                  <IcSubs />
                </button>
                {menu === "subs" && (() => {
                  // the site's own dub menu when the stream itself has one language
                  const siteDubs = (st?.av?.alt || [])
                    .filter((a) => a.dom != null)
                    .map((a) => ({ id: "dom:" + a.dom, label: a.label, selected: !!a.selected }));
                  const audio = st?.av?.audio?.length ? st.av.audio : siteDubs;
                  const text = st?.av?.text?.length
                    ? st.av.text
                    : st?.tracks?.length
                      ? [{ id: "off", label: t("player.off", "Off"), selected: !st.tracks.some((x) => x.on) },
                         ...st.tracks.map((x) => ({ id: "tt:" + x.i, label: x.label, selected: x.on }))]
                      : [];
                  const col = (head, kind, items, empty) => (
                    <div className="dpc-av-col">
                      <div className="dpc-menu-head">{head}</div>
                      <div className="dpc-menu-list">
                        {kind === "text" && <>
                          <button className="dpc-menu-item" onClick={async () => {
                            setMessage("Searching…");
                            setMatches([]);
                            try { setMatches(await findSubs(contentKey)); setMessage(""); }
                            catch(e) { setMessage(e.message); }
                          }}>Look for Subtitles</button>
                          <label className="dpc-menu-item">Open subtitle file
                            <input hidden type="file" accept=".srt,.vtt,.ass,.ssa" onChange={e=>{
                              const f=e.target.files[0];
                              if (f) selectCaption(async()=>localSub(new Uint8Array(await f.arrayBuffer()),f.name));
                            }}/>
                          </label>
                          {message && <p role="status">{message}</p>}
                          {matches.map((row,i)=><button className="dpc-menu-item" key={i} style={{whiteSpace:"normal",height:"auto"}}
                            onClick={()=>selectCaption(()=>loadSub(contentKey,row))}>Apply · {subtitleLabel(row)}</button>)}
                        </>}
                        {items.length === 0 && (
                          <div className="dpc-menu-item is-on is-static">
                            <span className="dpc-check">✓</span>
                            <span className="dpc-menu-label">{empty}</span>
                          </div>
                        )}
                        {items.map((x) => (
                          <button
                            key={x.id}
                            className={`dpc-menu-item${x.selected ? " is-on" : ""}`}
                            onClick={() => send({ cmd: "track", kind, id: x.id })}
                          >
                            <span className="dpc-check">{x.selected ? "✓" : ""}</span>
                            <span className="dpc-menu-label">{x.label}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                  return (
                    <div className="dpc-menu dpc-av" role="menu">
                      {col(t("player.audio", "Audio"), "audio", audio, t("player.defaultAudio", "Default"))}
                      {col(t("player.subtitles", "Subtitles"), "text", text, t("player.off", "Off"))}
                    </div>
                  );
                })()}
              </div>
              {(() => {
                // Quality: what the server offers (Vidrift's API, or the site
                // player's own renditions). One rendition = shown, not pickable.
                const list = st?.av?.quality || [];
                const playing = qualityClass(st?.vw, st?.vh) || st?.av?.maxHeight || 0;
                if (!list.length && !playing) return null;
                const sel = list.find((x) => x.selected);
                const btnLabel = sel && !/^auto$/i.test(sel.label) ? shortQuality(sel.label) : playing ? shortQuality(playing + "p") : "Auto";
                return (
                  <div className="dpc-pop">
                    <button
                      className="dpc-btn dpc-btn--text"
                      onClick={() => setMenu(menu === "quality" ? null : "quality")}
                      aria-label={t("player.quality", "Quality")}
                      title={t("player.quality", "Quality")}
                    >
                      <IcQuality />
                      <span>{btnLabel}</span>
                    </button>
                    {menu === "quality" && (
                      <div className="dpc-menu" role="menu">
                        <div className="dpc-menu-head">{t("player.quality", "Quality")}</div>
                        <div className="dpc-menu-list">
                          {list.length > 1 ? (
                            list.map((x) => (
                              <button
                                key={x.id}
                                className={`dpc-menu-item${x.selected ? " is-on" : ""}`}
                                onClick={() => (send({ cmd: "track", kind: "quality", id: x.id }), setMenu(null))}
                              >
                                <span className="dpc-check">{x.selected ? "✓" : ""}</span>
                                <span className="dpc-menu-label">{x.label}</span>
                              </button>
                            ))
                          ) : (
                            <div className="dpc-menu-item is-on is-static">
                              <span className="dpc-check">✓</span>
                              <span className="dpc-menu-label">
                                {playing ? shortQuality(playing + "p") : "Auto"}
                                {" · "}
                                {t("player.qualityOnlyOne", "the only quality this server offers")}
                              </span>
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}
              <div className="dpc-pop">
                <button className="dpc-btn dpc-btn--text" onClick={() => setMenu(menu === "speed" ? null : "speed")} aria-label={t("player.speed", "Speed")}>
                  <IcSpeed />
                  <span>{(st?.rate || 1) === 1 ? "1x" : `${st.rate}x`}</span>
                </button>
                {menu === "speed" && (
                  <div className="dpc-menu" role="menu">
                    <div className="dpc-menu-head">{t("player.speed", "Speed")}</div>
                    <div className="dpc-menu-list">
                      {SPEEDS.map((r) => (
                        <button
                          key={r}
                          className={`dpc-menu-item${(st?.rate || 1) === r ? " is-on" : ""}`}
                          onClick={() => (send({ cmd: "rate", r }), setMenu(null))}
                        >
                          <span className="dpc-check">{(st?.rate || 1) === r ? "✓" : ""}</span>
                          <span className="dpc-menu-label">{r === 1 ? t("player.normal", "Normal") : `${r}x`}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              <div className="dpc-pop">
                <button className="dpc-btn dpc-btn--text" onClick={() => setMenu(menu === "servers" ? null : "servers")} aria-label={t("player.servers", "Servers")}>
                  <IcServer />
                  <span>{label(currentSource)}</span>
                </button>
                {menu === "servers" && serverList}
              </div>
              <button className="dpc-btn" onClick={onToggleFullscreen} aria-label={t("player.fullscreen", "Full screen")}>
                <IcFull on={fullscreen} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* site's own player: small chip to come back */}
      {siteMode && (
        <div className="dpc-site-chip">
          <button onClick={() => setSiteMode(false)}>{t("player.useSuperstreamControls", "Back to Superstream controls")}</button>
          <div className="dpc-pop">
            <button onClick={() => setMenu(menu === "servers" ? null : "servers")}>{label(currentSource)}</button>
            {menu === "servers" && serverList}
          </div>
          {extras}
        </div>
      )}

      {toast && <div className="dpc-toast" role="status">{toast}</div>}
    </>
  );
}
