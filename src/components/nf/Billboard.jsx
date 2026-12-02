// Netflix-style home billboard. Desktop: full-bleed backdrop with title,
// overview and Play / More Info. Phone: a tall poster card with genres and
// Play / My List (CSS switches the layout via html.phone).
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { imgUrl, tmdbFetch } from "../../utils/api";
import { getTrailerStream, trailerPreviewsAllowed } from "../../utils/invidious";
import { isAndroid, isTV } from "../../platform";
import { PlayIcon, BookmarkIcon, BookmarkFillIcon } from "../Icons";
import { genreNames } from "./genres";

const InfoIcon = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <circle cx="12" cy="12" r="9.5" />
    <path d="M12 11v6M12 7.5v.01" strokeLinecap="round" />
  </svg>
);

const VolumeIcon = ({ muted }) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M11 5 6 9H2v6h4l5 4z" />
    {muted ? <path d="m23 9-6 6M17 9l6 6" /> : <path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" />}
  </svg>
);

// YouTube iframe API command (enablejsapi=1)
const ytCommand = (iframe, func) =>
  iframe?.contentWindow?.postMessage(JSON.stringify({ event: "command", func, args: [] }), "*");

/** Muted trailer that fades in over the billboard after a short delay. */
function useTrailerPreview(item, apiKey, rootRef) {
  const [src, setSrc] = useState(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    setSrc(null);
    setVisible(false);
    if (!item || !apiKey) return;
    if (!trailerPreviewsAllowed(isAndroid && !isTV() ? "wifi" : "on")) return;
    let alive = true;
    const type = item.media_type === "tv" ? "tv" : "movie";
    const timer = setTimeout(async () => {
      try {
        const vids = await tmdbFetch(`/${type}/${item.id}/videos`, apiKey);
        const yt = (vids?.results || []).filter((v) => v.site === "YouTube");
        const key = (yt.find((v) => v.type === "Trailer") || yt.find((v) => v.type === "Teaser") || yt[0])?.key;
        if (!key) return;
        // direct MP4 through Invidious if available, else YouTube's privacy embed
        const url = await getTrailerStream(key);
        // phones: only a clean direct video; YouTube's mobile embed draws its
        // own play/pause overlay, which looks broken in the poster card
        const phone = isAndroid && !isTV();
        if (alive && (url || !phone)) setSrc(url ? { kind: "video", url } : { kind: "embed", key });
      } catch {}
    }, 2500);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [item?.id, apiKey]);

  // pause when the billboard scrolls away or the app is in the background
  useEffect(() => {
    const el = rootRef.current;
    if (!el || !src) return;
    let onScreen = true;
    const sync = () => {
      const play = onScreen && !document.hidden;
      const v = el.querySelector("video");
      if (v) play ? v.play().catch(() => {}) : v.pause();
      const f = el.querySelector("iframe");
      if (f) ytCommand(f, play ? "playVideo" : "pauseVideo");
    };
    const io = new IntersectionObserver(([e]) => {
      onScreen = e.intersectionRatio > 0.35;
      sync();
    }, { threshold: [0, 0.35, 1] });
    io.observe(el);
    document.addEventListener("visibilitychange", sync);
    return () => {
      io.disconnect();
      document.removeEventListener("visibilitychange", sync);
    };
  }, [src]);
  return { src, visible, setVisible };
}

export default function Billboard({ item, inList, onPlay, onInfo, onToggleList, apiKey }) {
  const { t } = useTranslation();
  const rootRef = useRef(null);
  const [muted, setMuted] = useState(true);
  const preview = useTrailerPreview(item, apiKey, rootRef);
  if (!item) return null;
  const title = item.title || item.name;
  const year = (item.release_date || item.first_air_date || "").slice(0, 4);
  const genres = genreNames(item);
  const isSeries = item.media_type === "tv";

  return (
    <section className={`nf-billboard${preview.visible ? " has-preview" : ""}`} aria-label={title} ref={rootRef}>
      <div className="nf-billboard-media">
        <img
          className="nf-billboard-backdrop"
          src={imgUrl(item.backdrop_path, "w1280")}
          alt=""
          decoding="async"
        />
        <img
          className="nf-billboard-poster"
          src={imgUrl(item.poster_path, "w780")}
          alt=""
          decoding="async"
        />
        {preview.src?.kind === "video" && (
          <video
            className="nf-billboard-video"
            src={preview.src.url}
            muted={muted}
            autoPlay
            playsInline
            loop
            preload="auto"
            onPlaying={() => preview.setVisible(true)}
            onError={() => preview.setVisible(false)}
          />
        )}
        {preview.src?.kind === "embed" && (
          <iframe
            className="nf-billboard-video nf-billboard-embed"
            title="Trailer preview"
            tabIndex={-1}
            allow="autoplay; encrypted-media"
            src={`https://www.youtube-nocookie.com/embed/${preview.src.key}?autoplay=1&mute=1&controls=0&disablekb=1&fs=0&iv_load_policy=3&modestbranding=1&playsinline=1&rel=0&loop=1&playlist=${preview.src.key}&enablejsapi=1`}
            // the embed has no "playing" event without the full API: show it
            // once loaded plus a moment for the first frame
            onLoad={() => setTimeout(() => preview.setVisible(true), 1800)}
          />
        )}
        <div className="nf-billboard-shade" />
      </div>
      {preview.visible && (
        <button
          className="nf-mute"
          onClick={() => {
            const next = !muted;
            setMuted(next);
            const f = rootRef.current?.querySelector("iframe");
            if (f) ytCommand(f, next ? "mute" : "unMute");
          }}
          aria-label={muted ? t("nf.unmuteTrailer", "Unmute trailer") : t("nf.muteTrailer", "Mute trailer")}
        >
          <VolumeIcon muted={muted} />
        </button>
      )}

      <div className="nf-billboard-body">
        <div className="nf-billboard-kicker">
          {isSeries ? t("nf.series", "Series") : t("nf.film", "Film")} · {t("nf.trendingNow", "Trending now")}
        </div>
        <h1 className="nf-billboard-title">{title}</h1>
        <div className="nf-billboard-meta">
          {item.vote_average > 0 && (
            <span className="nf-rating">★ {item.vote_average.toFixed(1)}</span>
          )}
          {year && <span>{year}</span>}
          {genres.length > 0 && (
            <span className="nf-genres">{genres.join(" • ")}</span>
          )}
        </div>
        {item.overview && (
          <p className="nf-billboard-overview">{item.overview}</p>
        )}
        <div className="nf-billboard-actions">
          <button className="nf-btn nf-btn-play" onClick={() => onPlay(item)}>
            <PlayIcon /> {t("nf.play", "Play")}
          </button>
          <button
            className="nf-btn nf-btn-list"
            onClick={() => onToggleList?.(item)}
            aria-pressed={!!inList}
          >
            {inList ? <BookmarkFillIcon /> : <BookmarkIcon />}
            {inList ? t("nf.inMyList", "In My List") : t("nf.myList", "My List")}
          </button>
          <button className="nf-btn nf-btn-info" onClick={() => onInfo(item)}>
            <InfoIcon /> {t("nf.moreInfo", "More Info")}
          </button>
        </div>
      </div>
    </section>
  );
}
