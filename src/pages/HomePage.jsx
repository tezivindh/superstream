import { useState, useEffect, useMemo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import MediaCard from "../components/MediaCard";
import TrendingCarousel from "../components/TrendingCarousel";
import { PlayIcon, StarIcon } from "../components/Icons";
import { imgUrl, tmdbFetch } from "../utils/api";
import { useRatings, getRatingForItem } from "../utils/useRatings";
import { isRestricted } from "../utils/ageRating";
import { storage } from "../utils/storage";
import { loadHomeLayout, loadHomeViewMode } from "../utils/homeLayout";
import { isAndroid } from "../platform";
import Billboard from "../components/nf/Billboard";
import NfRow from "../components/nf/NfRow";
import { BROWSE_GENRES } from "../components/nf/genres";
import { SuperstreamLogo } from "../components/Icons";
import { ProfileAvatar } from "../components/ProfilePicker";
import { getActiveProfile } from "../utils/profiles";

/**
 * Extract up to `count` unique, recently watched items from the user's
 * history (within the last 30 days).  Returns newest-first and dedupes
 * by TMDB id + media_type so we don't fire duplicate API calls.
 */
function getRecentHistoryItems(history, count = 5) {
  if (!history || history.length === 0) return [];
  const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const recent = history
    .filter((h) => h.watchedAt && h.watchedAt > thirtyDaysAgo)
    .sort((a, b) => b.watchedAt - a.watchedAt);

  const seen = new Set();
  const unique = [];
  for (const item of recent) {
    const key = `${item.media_type || "movie"}_${item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
    if (unique.length >= count) break;
  }
  return unique;
}

// Android (phone + TV): a plain horizontal poster strip instead of the
// desktop carousel. Swipe on phones, D-pad on TV (cards are focusable).
function HomeRow({
  items,
  title,
  onSelect,
  ratingsMap,
  watched,
  onMarkWatched,
  onMarkUnwatched,
  ...rest
}) {
  if (!isAndroid)
    return (
      <TrendingCarousel
        items={items}
        title={title}
        onSelect={onSelect}
        ratingsMap={ratingsMap}
        {...rest}
      />
    );
  return (
    <div className="section home-row">
      <div className="section-title">{title}</div>
      <div className="scroll-row">
        {items.map((item) => {
          const type = item.media_type === "tv" ? "tv" : "movie";
          const rd = ratingsMap?.[`${type}_${item.id}`] || {};
          return (
            <MediaCard
              key={`${type}_${item.id}`}
              item={item}
              onClick={() => onSelect(item)}
              progress={0}
              watched={watched}
              onMarkWatched={onMarkWatched}
              onMarkUnwatched={onMarkUnwatched}
              ageRating={rd.cert}
              restricted={rd.restricted}
            />
          );
        })}
      </div>
    </div>
  );
}

export default function HomePage({
  trending,
  trendingTV,
  loading,
  onSelect,
  progress,
  inProgress,
  offline,
  onRetry,
  watched,
  onMarkWatched,
  onMarkUnwatched,
  history,
  apiKey,
  isSaved,
  onToggleSave,
  newEpisodes = [],
}) {
  const { t } = useTranslation();
  const hero = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    return (
      trending.find(
        (m) =>
          m.backdrop_path &&
          m.release_date &&
          m.release_date <= today &&
          m.vote_average > 0,
      ) || trending[0]
    );
  }, [trending]);

  const [recommendedItems, setRecommendedItems] = useState([]);
  const [topRatedItems, setTopRatedItems] = useState([]);

  // Load layout config (order + visibility) once on mount
  const [layout] = useState(() => loadHomeLayout());
  const { order: rowOrder, visible: rowVisible } = layout;

  const [viewMode] = useState(() => loadHomeViewMode());
  // Phone header chips: null = everything, "tv" / "movie" = one kind only
  const [kind, setKind] = useState(null);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const main = document.querySelector(".main");
    if (!main) return;
    const onScroll = () => setScrolled(main.scrollTop > 40);
    main.addEventListener("scroll", onScroll, { passive: true });
    return () => main.removeEventListener("scroll", onScroll);
  }, []);

  // All items for batch ratings fetch
  const allItems = useMemo(
    () => [
      ...inProgress,
      ...trending.map((i) => ({ ...i, media_type: "movie" })),
      ...trendingTV.map((i) => ({ ...i, media_type: "tv" })),
      ...recommendedItems,
      ...topRatedItems,
    ],
    [inProgress, trending, trendingTV, recommendedItems, topRatedItems],
  );

  const { ratingsMap, ageLimitSetting } = useRatings(allItems);

  const getRating = useCallback(
    (item) => getRatingForItem(item, ratingsMap),
    [ratingsMap],
  );
  const itemRestricted = useCallback(
    (item) =>
      isRestricted(getRatingForItem(item, ratingsMap).minAge, ageLimitSetting),
    [ratingsMap, ageLimitSetting],
  );

  // Enrich ratingsMap with restricted flag for carousels
  const enrichedRatingsMap = useMemo(() => {
    const out = {};
    for (const [k, v] of Object.entries(ratingsMap)) {
      out[k] = { ...v, restricted: isRestricted(v.minAge, ageLimitSetting) };
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ratingsMap, ageLimitSetting]);

  // Filter recommended items that exceed age limit setting
  const filteredRecommendedItems = useMemo(() => {
    return recommendedItems.filter((item) => !itemRestricted(item));
  }, [recommendedItems, itemRestricted]);

  // Fetch personalised recommendations from multiple recent history items
  useEffect(() => {
    if (!apiKey || offline || !history || history.length === 0) return;
    const sources = getRecentHistoryItems(history, 5);
    if (sources.length === 0) return;

    const controller = new AbortController();

    // Build a Set of already-watched TMDB ids for dedup
    const watchedIds = new Set(
      (history || []).map((h) => `${h.media_type || "movie"}_${h.id}`),
    );

    // For each source, try /recommendations first, fall back to /similar
    const fetches = sources.map((source) => {
      const type = source.media_type === "tv" ? "tv" : "movie";
      return tmdbFetch(`/${type}/${source.id}/recommendations`, apiKey, {
        signal: controller.signal,
      })
        .then((data) => {
          const results = (data.results || []).map((i) => ({
            ...i,
            media_type: type,
          }));
          if (results.length > 0) return results;
          // Fall back to /similar if /recommendations returned nothing
          return tmdbFetch(`/${type}/${source.id}/similar`, apiKey, {
            signal: controller.signal,
          }).then((d) =>
            (d.results || []).map((i) => ({ ...i, media_type: type })),
          );
        })
        .catch(() => []);
    });

    Promise.all(fetches)
      .then((arrays) => {
        // Interleave results from each source for variety
        const merged = [];
        const maxLen = Math.max(...arrays.map((a) => a.length));
        for (let i = 0; i < maxLen; i++) {
          for (const arr of arrays) {
            if (arr[i]) merged.push(arr[i]);
          }
        }

        // Deduplicate and filter out already-watched items
        const seen = new Set();
        const deduped = merged.filter((item) => {
          const key = `${item.media_type}_${item.id}`;
          if (seen.has(key) || watchedIds.has(key)) return false;
          seen.add(key);
          return true;
        });

        setRecommendedItems(deduped.slice(0, 20));
      })
      .catch((e) => {
        if (e.name !== "AbortError")
          console.warn("Recommendations fetch failed", e);
      });

    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey, offline, history?.length]);

  // Fetch top rated movies + TV, merge and shuffle
  useEffect(() => {
    if (!apiKey || offline) return;
    const controller = new AbortController();
    Promise.all([
      tmdbFetch("/movie/top_rated?page=1", apiKey, {
        signal: controller.signal,
      }),
      tmdbFetch("/tv/top_rated?page=1", apiKey, { signal: controller.signal }),
    ])
      .then(([moviesData, tvData]) => {
        const movies = (moviesData.results || [])
          .slice(0, 8)
          .map((i) => ({ ...i, media_type: "movie" }));
        const tv = (tvData.results || [])
          .slice(0, 8)
          .map((i) => ({ ...i, media_type: "tv" }));
        // Interleave movies and TV for variety
        const merged = [];
        const max = Math.max(movies.length, tv.length);
        for (let i = 0; i < max; i++) {
          if (movies[i]) merged.push(movies[i]);
          if (tv[i]) merged.push(tv[i]);
        }
        setTopRatedItems(merged);
      })
      .catch((e) => {
        if (e.name !== "AbortError") console.warn("Top rated fetch failed", e);
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey, offline]);

  // Stable pre-built item arrays for carousels, capped at 10
  const trendingMovieItems = useMemo(
    () => trending.slice(0, 10).map((i) => ({ ...i, media_type: "movie" })),
    [trending],
  );
  const trendingTVItems = useMemo(
    () => trendingTV.slice(0, 10).map((i) => ({ ...i, media_type: "tv" })),
    [trendingTV],
  );

  return (
    <div className="fade-in">
      {/* ── Offline ── */}
      {offline && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            minHeight: "60vh",
            gap: 16,
            color: "var(--text2)",
          }}
        >
          <div style={{ fontSize: 48 }}>📡</div>
          <div style={{ fontSize: 20, fontWeight: 600, color: "var(--text)" }}>
            {t("home.offline.title")}
          </div>
          <div style={{ fontSize: 14, color: "var(--text3)" }}>
            {t("home.offline.text")}
          </div>
          <button
            className="btn btn-primary"
            style={{ marginTop: 8 }}
            onClick={onRetry}
          >
            {t("home.offline.retry")}
          </button>
        </div>
      )}

      {!offline && loading && viewMode === "list" && (
        <div className="loader">
          <div className="spinner" />
        </div>
      )}

      {/* ── Netflix layout (default "rows" view) ── */}
      {viewMode !== "list" && !offline && (
        <NetflixHome
          kind={kind}
          setKind={setKind}
          scrolled={scrolled}
          loading={loading}
          trendingMovieItems={trendingMovieItems}
          trendingTVItems={trendingTVItems}
          inProgress={inProgress}
          recommended={filteredRecommendedItems}
          topRated={topRatedItems}
          rowOrder={rowOrder}
          rowVisible={rowVisible}
          progress={progress}
          ratingsMap={enrichedRatingsMap}
          onSelect={onSelect}
          isSaved={isSaved}
          onToggleSave={onToggleSave}
          newEpisodes={newEpisodes}
          apiKey={apiKey}
          t={t}
        />
      )}

      {/* ── Classic list view (Settings → Home → list) ── */}
      {viewMode === "list" && !loading && hero && (
        <div className="hero">
          <div
            className="hero-bg"
            style={{
              backgroundImage: `url(${imgUrl(hero.backdrop_path, "original")})`,
            }}
          />
          <div className="hero-gradient" />
          <div className="hero-content">
            <div className="hero-type">{t("home.heroType")}</div>
            <div className="hero-title">{hero.title || hero.name}</div>
            <div className="hero-meta">
              {hero.vote_average > 0 && (
                <span className="hero-rating">
                  <StarIcon /> {hero.vote_average.toFixed(1)}
                </span>
              )}
              <span>{hero.release_date?.slice(0, 4)}</span>
            </div>
            <div className="hero-overview">{hero.overview}</div>
            <div className="hero-actions">
              <button
                className="btn btn-primary"
                onClick={() => onSelect(hero)}
              >
                <PlayIcon /> {t("home.watchNow")}
              </button>
              <button
                className="btn btn-secondary"
                onClick={() => onSelect(hero)}
              >
                {t("home.moreInfo")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Rows in user-configured order ── */}
      {viewMode === "list" && rowOrder.map((id) => {
        if (!rowVisible[id]) return null;

        if (id === "continue") {
          if (inProgress.length === 0) return null;
          return (
            <div key="continue" className="section">
              <div className="section-title">{t("home.rows.continue")}</div>
              <div className={isAndroid ? "scroll-row" : "cards-grid"}>
                {inProgress.map((item) => {
                  const pk =
                    item.media_type === "movie"
                      ? `movie_${item.id}`
                      : `tv_${item.id}_s${item.season}e${item.episode}`;
                  const r = getRating(item);
                  const restr = itemRestricted(item);
                  return (
                    <MediaCard
                      key={`${item.media_type}_${item.id}`}
                      item={item}
                      onClick={() => onSelect(item)}
                      progress={progress[pk] || 0}
                      watched={watched}
                      onMarkWatched={onMarkWatched}
                      onMarkUnwatched={onMarkUnwatched}
                      ageRating={r.cert}
                      restricted={restr}
                    />
                  );
                })}
              </div>
            </div>
          );
        }

        // Render a section as a flat cards-grid (list view)
        const renderList = (key, title, titleHighlight, items) => {
          if (!items || items.length === 0) return null;
          return (
            <div key={key} className="section">
              <div className="section-title">
                {titleHighlight ? (
                  <>
                    {title}&nbsp;
                    <span style={{ color: "var(--red)" }}>
                      {titleHighlight}
                    </span>
                  </>
                ) : (
                  title
                )}
              </div>
              <div className="cards-grid">
                {items.map((item) => {
                  const type = item.media_type === "tv" ? "tv" : "movie";
                  const rk = `${type}_${item.id}`;
                  const rd = enrichedRatingsMap[rk] || {};
                  return (
                    <MediaCard
                      key={`${item.media_type}_${item.id}`}
                      item={item}
                      onClick={() => onSelect(item)}
                      progress={0}
                      watched={watched}
                      onMarkWatched={onMarkWatched}
                      onMarkUnwatched={onMarkUnwatched}
                      ageRating={rd.cert}
                      restricted={rd.restricted}
                    />
                  );
                })}
              </div>
            </div>
          );
        };

        if (id === "recommended") {
          if (filteredRecommendedItems.length === 0) return null;
          if (viewMode === "list")
            return renderList(
              "recommended",
              t("home.rows.recommended"),
              null,
              filteredRecommendedItems,
            );
          return (
            <HomeRow
              watched={watched}
              onMarkWatched={onMarkWatched}
              onMarkUnwatched={onMarkUnwatched}
              key="recommended"
              items={filteredRecommendedItems}
              title={t("home.rows.recommended")}
              onSelect={onSelect}
              ratingsMap={enrichedRatingsMap}
            />
          );
        }

        if (id === "trendingMovies") {
          if (trendingMovieItems.length === 0) return null;
          if (viewMode === "list")
            return renderList(
              "trendingMovies",
              t("home.rows.trendingMovies"),
              null,
              trendingMovieItems,
            );
          return (
            <HomeRow
              watched={watched}
              onMarkWatched={onMarkWatched}
              onMarkUnwatched={onMarkUnwatched}
              key="trendingMovies"
              items={trendingMovieItems}
              title={t("home.rows.trendingMovies")}
              onSelect={onSelect}
              ratingsMap={enrichedRatingsMap}
            />
          );
        }

        if (id === "trendingTV") {
          if (trendingTVItems.length === 0) return null;
          if (viewMode === "list")
            return renderList(
              "trendingTV",
              t("home.rows.trendingTV"),
              null,
              trendingTVItems,
            );
          return (
            <HomeRow
              watched={watched}
              onMarkWatched={onMarkWatched}
              onMarkUnwatched={onMarkUnwatched}
              key="trendingTV"
              items={trendingTVItems}
              title={t("home.rows.trendingTV")}
              onSelect={onSelect}
              ratingsMap={enrichedRatingsMap}
            />
          );
        }

        if (id === "topRated") {
          if (topRatedItems.length === 0) return null;
          if (viewMode === "list")
            return renderList(
              "topRated",
              t("home.rows.topRated"),
              null,
              topRatedItems,
            );
          return (
            <HomeRow
              watched={watched}
              onMarkWatched={onMarkWatched}
              onMarkUnwatched={onMarkUnwatched}
              key="topRated"
              items={topRatedItems}
              title={t("home.rows.topRated")}
              onSelect={onSelect}
              ratingsMap={enrichedRatingsMap}
            />
          );
        }

        return null;
      })}
    </div>
  );
}

// ── Netflix-style home ───────────────────────────────────────────────────────
const progressKey = (item) =>
  item.media_type === "movie"
    ? `movie_${item.id}`
    : `tv_${item.id}_s${item.season}e${item.episode}`;

function NetflixHome({
  kind,
  setKind,
  scrolled,
  loading,
  trendingMovieItems,
  trendingTVItems,
  inProgress,
  recommended,
  topRated,
  rowOrder,
  rowVisible,
  progress,
  ratingsMap,
  onSelect,
  isSaved,
  onToggleSave,
  newEpisodes,
  apiKey,
  t,
}) {
  const only = (items) =>
    kind ? items.filter((i) => (i.media_type === "tv" ? "tv" : "movie") === kind) : items;

  const billboard = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    const pool =
      kind === "tv" ? trendingTVItems : kind === "movie" ? trendingMovieItems : [...trendingMovieItems, ...trendingTVItems];
    return (
      pool.find(
        (m) =>
          m.backdrop_path &&
          m.poster_path &&
          (m.release_date || m.first_air_date || "") <= today &&
          m.vote_average > 0,
      ) || pool[0]
    );
  }, [kind, trendingMovieItems, trendingTVItems]);

  const ratingFor = (item) =>
    ratingsMap[`${item.media_type === "tv" ? "tv" : "movie"}_${item.id}`] || {};
  const progressFor = (item) => progress[progressKey(item)] || 0;

  const rows = [];
  for (const id of rowOrder) {
    if (!rowVisible[id]) continue;
    if (id === "continue")
      rows.push(
        <NfRow key={id} variant="continue" title={t("home.rows.continue")} items={only(inProgress)} onSelect={(it) => onSelect({ ...it, __autoplay: true })} progressFor={progressFor} ratingFor={ratingFor} />,
      );
    else if (id === "newEpisodes")
      rows.push(
        <NfRow key={id} title={t("home.rows.newEpisodes", "New Episodes")} items={only(newEpisodes || [])} onSelect={onSelect} ratingFor={ratingFor} />,
      );
    else if (id === "recommended")
      rows.push(
        <NfRow key={id} title={t("home.rows.recommended")} items={only(recommended)} onSelect={onSelect} ratingFor={ratingFor} />,
      );
    else if (id === "trendingMovies" && kind !== "tv")
      rows.push(
        <NfRow key={id} variant="top10" title={t("nf.top10Movies", "Top 10 Movies This Week")} items={trendingMovieItems} onSelect={onSelect} ratingFor={ratingFor} />,
      );
    else if (id === "trendingTV" && kind !== "movie")
      rows.push(
        <NfRow key={id} variant="top10" title={t("nf.top10Series", "Top 10 Series This Week")} items={trendingTVItems} onSelect={onSelect} ratingFor={ratingFor} />,
      );
    else if (id === "topRated")
      rows.push(
        <NfRow key={id} title={t("home.rows.topRated")} items={only(topRated)} onSelect={onSelect} ratingFor={ratingFor} />,
      );
  }

  return (
    <>
      <header className={`nf-topbar${scrolled ? " solid" : ""}`}>
        <span className="nf-topbar-logo">
          <SuperstreamLogo />
        </span>
        {[
          ["tv", "TV Shows"],
          ["movie", "Movies"],
        ].map(([k, label]) => (
          <button
            key={k}
            className={`nf-topbar-chip${kind === k ? " active" : ""}`}
            aria-pressed={kind === k}
            onClick={() => setKind(kind === k ? null : k)}
          >
            {label}
          </button>
        ))}
        <button
          className="nf-topbar-chip"
          onClick={() => window.dispatchEvent(new CustomEvent("superstream:browse", { detail: { id: "action" } }))}
        >
          Categories
        </button>
        <button
          className="nf-topbar-profile"
          aria-label="Switch profile"
          onClick={() => window.dispatchEvent(new Event("superstream:profiles-open"))}
        >
          <ProfileAvatar profile={getActiveProfile()} size={30} />
        </button>
      </header>

      {loading ? (
        <div aria-busy="true" aria-label={t("app.loading")}>
          <div className="nf-skeleton-bill" />
          {[0, 1, 2].map((r) => (
            <div key={r} className="nf-skeleton-row">
              {Array.from({ length: 8 }, (_, i) => (
                <div key={i} className="nf-skeleton-card" />
              ))}
            </div>
          ))}
        </div>
      ) : (
        <>
          <Billboard
            item={billboard}
            inList={billboard ? isSaved?.(billboard) : false}
            onPlay={(it) => onSelect({ ...it, __autoplay: true })}
            onInfo={onSelect}
            onToggleList={onToggleSave}
            apiKey={apiKey}
          />
          <div className="nf-rows">
            {rows}
            <section className="nf-row nf-browse-row">
              <h2 className="nf-row-title">{t("nf.browseByGenre", "Browse by genre")}</h2>
              <div className="nf-browse-chips">
                {BROWSE_GENRES.map((g) => (
                  <button
                    key={g.id}
                    className="nf-browse-chip"
                    onClick={() => window.dispatchEvent(new CustomEvent("superstream:browse", { detail: { id: g.id } }))}
                  >
                    {g.label}
                  </button>
                ))}
              </div>
            </section>
          </div>
        </>
      )}
    </>
  );
}
