// Netflix-style horizontal row.
//  variant "poster"   – 2:3 posters (default)
//  variant "continue" – 16:9 cards with progress bar + episode label
//  variant "top10"    – big rank numbers next to posters
// Phones swipe (scroll-snap); desktop also gets hover arrows that page the
// row. Cards are real <button>s so TV remotes / keyboards can focus them.
import { useRef, useState, useEffect, useCallback } from "react";
import { imgUrl } from "../../utils/api";
import { ChevronLeftIcon, ChevronRightIcon } from "../Icons";

function Card({ item, variant, rank, progress, ageRating, restricted, onSelect }) {
  const title = item.title || item.name;
  const landscape = variant === "continue";
  const img = landscape
    ? imgUrl(item.backdrop_path || item.poster_path, "w500")
    : imgUrl(item.poster_path, "w342");
  const epLabel =
    item.media_type === "tv" && item.season != null && item.episode != null
      ? `S${item.season}:E${item.episode}`
      : null;

  return (
    <button
      className={`nf-card nf-card-${variant}${restricted ? " is-restricted" : ""}`}
      onClick={() => onSelect(item)}
      aria-label={`${title}${epLabel ? ", " + epLabel : ""}`}
      data-gamepad-card=""
    >
      {variant === "top10" && (
        <span className="nf-rank" aria-hidden="true">
          {rank}
        </span>
      )}
      <span className="nf-card-art">
        {img ? (
          <img src={img} alt="" loading="lazy" decoding="async" />
        ) : (
          <span className="nf-card-fallback">{title}</span>
        )}
        {ageRating && <span className="nf-card-age">{ageRating}</span>}
        {item.newEpisode && (
          <span className="nf-card-ribbon">
            {item.newEpisode.e ? `New · S${item.newEpisode.s}:E${item.newEpisode.e}` : "New episode"}
          </span>
        )}
        {landscape && (
          <>
            <span className="nf-card-play" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
                <path d="M8 5v14l11-7z" />
              </svg>
            </span>
            <span className="nf-progress">
              <span style={{ width: `${Math.max(2, Math.min(100, progress || 0))}%` }} />
            </span>
          </>
        )}
      </span>
      {landscape && (
        <span className="nf-card-caption">
          <span className="nf-card-title">{title}</span>
          {epLabel && <span className="nf-card-sub">{epLabel}</span>}
        </span>
      )}
    </button>
  );
}

export default function NfRow({
  title,
  items,
  variant = "poster",
  onSelect,
  progressFor,
  ratingFor,
}) {
  const track = useRef(null);
  const [edges, setEdges] = useState({ start: true, end: false });

  const update = useCallback(() => {
    const el = track.current;
    if (!el) return;
    setEdges({
      start: el.scrollLeft <= 4,
      end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 4,
    });
  }, []);

  useEffect(() => {
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [update, items?.length]);

  if (!items || items.length === 0) return null;

  const page = (dir) => {
    const el = track.current;
    if (el) el.scrollBy({ left: dir * el.clientWidth * 0.9, behavior: "smooth" });
  };

  return (
    <section className={`nf-row nf-row-${variant}`}>
      <h2 className="nf-row-title">{title}</h2>
      <div className="nf-row-viewport">
        {!edges.start && (
          <button className="nf-row-arrow left" onClick={() => page(-1)} aria-label="Scroll left" tabIndex={-1} data-gamepad-ignore="">
            <ChevronLeftIcon />
          </button>
        )}
        <div className="nf-row-track" ref={track} onScroll={update}>
          {items.map((item, i) => {
            const r = ratingFor?.(item) || {};
            return (
              <Card
                key={`${item.media_type}_${item.id}_${item.season ?? ""}_${item.episode ?? ""}`}
                item={item}
                variant={variant}
                rank={i + 1}
                progress={progressFor?.(item)}
                ageRating={r.cert}
                restricted={r.restricted}
                onSelect={onSelect}
              />
            );
          })}
        </div>
        {!edges.end && (
          <button className="nf-row-arrow right" onClick={() => page(1)} aria-label="Scroll right" tabIndex={-1} data-gamepad-ignore="">
            <ChevronRightIcon />
          </button>
        )}
      </div>
    </section>
  );
}
