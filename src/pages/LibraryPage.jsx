// "My List" (Netflix-style): tabs for the watchlist, things in progress and
// watch history. Same data and callbacks as before (App.jsx).
import { useCallback, useMemo, useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { imgUrl } from "../utils/api";
import { WatchedIcon, BookmarkIcon, CloseIcon } from "../components/Icons";
import { useRatings, getRatingForItem } from "../utils/useRatings";
import { isRestricted } from "../utils/ageRating";
import { storage, STORAGE_KEYS } from "../utils/storage";
import { DetailTabs } from "../components/nf/DetailBits";

const progressKey = (item) =>
  item.media_type === "movie"
    ? `movie_${item.id}`
    : `tv_${item.id}_s${item.season}e${item.episode}`;

function Empty({ title, text }) {
  return (
    <div className="nf-list-empty">
      <BookmarkIcon />
      <h3>{title}</h3>
      <p>{text}</p>
    </div>
  );
}

export default function LibraryPage({
  history,
  inProgress,
  saved,
  progress,
  onSelect,
  watched,
  onRemoveHistory,
  onRemoveSaved,
}) {
  const { t, i18n } = useTranslation();
  const allItems = useMemo(() => [...inProgress, ...saved], [inProgress, saved]);
  const { ratingsMap, ageLimitSetting } = useRatings(allItems);

  const [sort, setSort] = useState(
    () => storage.get(STORAGE_KEYS.LIBRARY_SORT) || "manual",
  );
  useEffect(() => {
    const handler = (e) => setSort(e.detail);
    window.addEventListener("superstream:library-sort-changed", handler);
    return () =>
      window.removeEventListener("superstream:library-sort-changed", handler);
  }, []);

  // Open on the first tab that has something in it
  const [tab, setTab] = useState(() =>
    saved.length ? "list" : inProgress.length ? "continue" : history.length ? "history" : "list",
  );

  const restrictedFor = useCallback(
    (item) => isRestricted(getRatingForItem(item, ratingsMap).minAge, ageLimitSetting),
    [ratingsMap, ageLimitSetting],
  );

  const tabs = [
    ["list", `My List${saved.length ? ` (${saved.length})` : ""}`],
    ["continue", t("library.continueWatching")],
    ["history", t("library.watchHistory")],
  ];

  return (
    <div className="fade-in nf-page">
      <h1 className="nf-page-title">My List</h1>
      <DetailTabs tabs={tabs} value={tab} onChange={setTab} />

      {tab === "list" &&
        (saved.length === 0 ? (
          <Empty
            title={t("library.emptyTitle")}
            text="Tap My List on any title to save it here."
          />
        ) : (
          <>
            {sort !== "manual" && (
              <p className="nf-list-note">{t(`library.sort.${sort}`)}</p>
            )}
            <div className="nf-grid">
              {saved.map((item) => (
                <div key={`${item.media_type}_${item.id}`} className="nf-list-poster">
                  <button
                    className={`nf-grid-card${restrictedFor(item) ? " is-restricted" : ""}`}
                    onClick={() => onSelect(item)}
                    aria-label={item.title || item.name}
                  >
                    {item.poster_path ? (
                      <img src={imgUrl(item.poster_path, "w342")} alt="" loading="lazy" decoding="async" />
                    ) : (
                      <span className="nf-card-fallback">{item.title || item.name}</span>
                    )}
                    {item.media_type === "movie" && watched?.[`movie_${item.id}`] && (
                      <span className="nf-list-watched">
                        <WatchedIcon size={18} />
                      </span>
                    )}
                  </button>
                  {onRemoveSaved && (
                    <button
                      className="nf-list-remove"
                      aria-label={`Remove ${item.title || item.name} from My List`}
                      title="Remove from My List"
                      onClick={() => onRemoveSaved(item)}
                    >
                      <CloseIcon />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </>
        ))}

      {tab === "continue" &&
        (inProgress.length === 0 ? (
          <Empty title="Nothing in progress" text="Titles you start watching show up here." />
        ) : (
          <div className="nf-grid nf-grid-land">
            {inProgress.map((item) => {
              const pk = progressKey(item);
              const ep =
                item.media_type === "tv" && item.season != null
                  ? `S${item.season}:E${item.episode}${item.episodeName ? " · " + item.episodeName : ""}`
                  : null;
              return (
                <button
                  key={pk}
                  className="nf-card nf-card-continue"
                  onClick={() => onSelect(item)}
                  aria-label={`${item.title}${ep ? ", " + ep : ""}`}
                >
                  <span className="nf-card-art">
                    <img
                      src={imgUrl(item.backdrop_path || item.poster_path, "w500")}
                      alt=""
                      loading="lazy"
                      decoding="async"
                    />
                    <span className="nf-card-play" aria-hidden="true">
                      <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
                        <path d="M8 5v14l11-7z" />
                      </svg>
                    </span>
                    <span className="nf-progress">
                      <span style={{ width: `${Math.max(2, Math.min(100, progress[pk] || 0))}%` }} />
                    </span>
                  </span>
                  <span className="nf-card-caption">
                    <span className="nf-card-title">{item.title}</span>
                    {ep && <span className="nf-card-sub">{ep}</span>}
                  </span>
                </button>
              );
            })}
          </div>
        ))}

      {tab === "history" &&
        (history.length === 0 ? (
          <Empty title="No history yet" text="Everything you watch is listed here." />
        ) : (
          <div className="nf-history">
            {history.map((item) => {
              const pk = progressKey(item);
              return (
                <div key={`${pk}_${item.watchedAt}`} className="nf-history-row">
                  <button className="nf-history-main" onClick={() => onSelect(item)}>
                    <span className="nf-history-thumb">
                      {(item.backdrop_path || item.poster_path) && (
                        <img
                          src={imgUrl(item.backdrop_path || item.poster_path, item.backdrop_path ? "w300" : "w154")}
                          alt=""
                          loading="lazy"
                        />
                      )}
                    </span>
                    <span className="nf-history-text">
                      <span className="nf-history-title">
                        {item.title}
                        {watched?.[pk] && <WatchedIcon size={16} />}
                      </span>
                      <span className="nf-history-sub">
                        {item.media_type === "tv" && item.season != null && item.episode != null
                          ? `S${item.season}:E${item.episode}${item.episodeName ? " · " + item.episodeName : ""} · `
                          : `${t("common.movie")} · `}
                        {new Date(item.watchedAt).toLocaleDateString(i18n.language, {
                          month: "short",
                          day: "numeric",
                          year: "numeric",
                        })}
                      </span>
                    </span>
                  </button>
                  {onRemoveHistory && (
                    <button
                      className="nf-history-remove"
                      aria-label={`${t("library.removeFromHistory")}: ${item.title}`}
                      title={t("library.removeFromHistory")}
                      onClick={() => onRemoveHistory(item)}
                    >
                      <CloseIcon />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ))}
    </div>
  );
}
