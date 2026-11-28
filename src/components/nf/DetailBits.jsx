// Netflix-style title-page pieces shared by MoviePage and TVPage:
//  IconAction   – icon over a small label (My List, Trailer, Watched…)
//  MoreMenu     – "⋮ More": popover on desktop, bottom sheet on phones
//  MoreLikeThis – /recommendations grid
//  DetailTabs   – Episodes | More Like This
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { imgUrl, tmdbFetch } from "../../utils/api";

export function IconAction({ icon, label, onClick, active, disabled, title }) {
  return (
    <button
      className={`nf-icon-action${active ? " is-active" : ""}`}
      onClick={onClick}
      disabled={disabled}
      title={title || label}
      aria-pressed={active == null ? undefined : !!active}
    >
      <span className="nf-icon-action-icon">{icon}</span>
      <span className="nf-icon-action-label">{label}</span>
    </button>
  );
}

const DotsIcon = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <circle cx="12" cy="5" r="2" />
    <circle cx="12" cy="12" r="2" />
    <circle cx="12" cy="19" r="2" />
  </svg>
);

/** items: [{ label, icon?, onClick, danger? }] (falsy entries are skipped) */
export function MoreMenu({ items, title }) {
  const [open, setOpen] = useState(false);
  const list = items.filter(Boolean);
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  if (list.length === 0) return null;

  return (
    <>
      <IconAction icon={<DotsIcon />} label="More" onClick={() => setOpen(true)} />
      {open &&
        createPortal(
          // class contains "overlay": Android Back closes it (dismissActiveOverlay)
          <div className="nf-sheet-overlay" onClick={() => setOpen(false)} data-gamepad-close="">
            <div
              className="nf-sheet"
              role="menu"
              aria-label={title || "More"}
              onClick={(e) => e.stopPropagation()}
            >
              {title && <div className="nf-sheet-title">{title}</div>}
              {list.map((it) => (
                <button
                  key={it.label}
                  role="menuitem"
                  className={`nf-sheet-item${it.danger ? " is-danger" : ""}`}
                  onClick={() => {
                    setOpen(false);
                    it.onClick();
                  }}
                >
                  {it.icon && <span className="nf-sheet-icon">{it.icon}</span>}
                  {it.label}
                </button>
              ))}
              <button className="nf-sheet-cancel" onClick={() => setOpen(false)}>
                Cancel
              </button>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

export function MoreLikeThis({ type, id, apiKey, onSelect }) {
  const [items, setItems] = useState(null);
  useEffect(() => {
    if (!apiKey || !id) return;
    let alive = true;
    setItems(null);
    tmdbFetch(`/${type}/${id}/recommendations`, apiKey)
      .then((d) => d?.results?.length ? d : tmdbFetch(`/${type}/${id}/similar`, apiKey))
      .then((d) => {
        if (!alive) return;
        setItems(
          (d?.results || [])
            .filter((r) => r.poster_path)
            .slice(0, 18)
            .map((r) => ({ ...r, media_type: type })),
        );
      })
      .catch(() => alive && setItems([]));
    return () => {
      alive = false;
    };
  }, [type, id, apiKey]);

  if (items === null)
    return (
      <div className="nf-grid" aria-busy="true">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="nf-skeleton-card nf-grid-skel" />
        ))}
      </div>
    );
  if (items.length === 0)
    return <p className="nf-empty">No similar titles found.</p>;
  return (
    <div className="nf-grid">
      {items.map((it) => (
        <button
          key={it.id}
          className="nf-grid-card"
          onClick={() => onSelect?.(it)}
          aria-label={it.title || it.name}
        >
          <img src={imgUrl(it.poster_path, "w342")} alt="" loading="lazy" decoding="async" />
        </button>
      ))}
    </div>
  );
}

export function DetailTabs({ tabs, value, onChange }) {
  return (
    <div className="nf-tabs" role="tablist">
      {tabs.map(([key, label]) => (
        <button
          key={key}
          role="tab"
          aria-selected={value === key}
          className={`nf-tab${value === key ? " is-active" : ""}`}
          onClick={() => onChange(key)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
