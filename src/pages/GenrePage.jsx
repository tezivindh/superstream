// Browse by genre (TMDB /discover): Movies | TV, sort, infinite grid.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { imgUrl, tmdbFetch } from "../utils/api";
import { DetailTabs } from "../components/nf/DetailBits";
import { BROWSE_GENRES } from "../components/nf/genres";

const SORTS = [
  ["popularity.desc", "Popular"],
  ["vote_average.desc", "Top rated"],
  ["newest", "Newest"],
];

export default function GenrePage({ genre, apiKey, onSelect, onPickGenre }) {
  const g = BROWSE_GENRES.find((x) => x.id === genre?.id) || BROWSE_GENRES[0];
  const [kind, setKind] = useState(genre?.kind || (g.movie ? "movie" : "tv"));
  const [sort, setSort] = useState("popularity.desc");
  const [items, setItems] = useState([]);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const { t } = useTranslation();
  const sentinel = useRef(null);

  // some genres exist only for movies or only for TV
  useEffect(() => {
    if (!g[kind]) setKind(g.movie ? "movie" : "tv");
  }, [g.id, kind]);
  const genreIds = kind === "movie" ? g.movie : g.tv;

  // reset when genre / kind / sort change
  useEffect(() => {
    setItems([]);
    setPage(1);
    setDone(false);
    setFailed(false);
  }, [g.id, kind, sort]);

  useEffect(() => {
    if (!apiKey || !genreIds || done) return;
    let alive = true;
    setLoading(true);
    setFailed(false);
    const today = new Date().toISOString().slice(0, 10);
    const params = new URLSearchParams({
      with_genres: genreIds,
      page: String(page),
      include_adult: "false",
      sort_by: sort === "newest" ? (kind === "movie" ? "primary_release_date.desc" : "first_air_date.desc") : sort,
    });
    if (sort === "vote_average.desc") params.set("vote_count.gte", "300");
    if (sort === "newest") params.set(kind === "movie" ? "primary_release_date.lte" : "first_air_date.lte", today);
    if (sort === "newest") params.set("vote_count.gte", "20");
    if (g.lang) params.set("with_original_language", g.lang);
    tmdbFetch(`/discover/${kind}?${params}`, apiKey)
      .then((d) => {
        if (!alive) return;
        const add = (d?.results || []).filter((r) => r.poster_path).map((r) => ({ ...r, media_type: kind }));
        setItems((prev) => {
          const seen = new Set(prev.map((p) => p.id));
          return [...prev, ...add.filter((a) => !seen.has(a.id))];
        });
        if (!d?.results?.length || page >= (d.total_pages || 1) || page >= 25) setDone(true);
      })
      .catch(() => {
        if (!alive) return;
        setFailed(true);
        setDone(true);
      })
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [apiKey, genreIds, kind, sort, page, done, g.lang, retryTick]);

  // load more when the end of the grid comes into view
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting && !loading && !done) setPage((p) => p + 1);
      },
      { rootMargin: "800px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [loading, done]);

  const tabs = [
    g.movie && ["movie", "Movies"],
    g.tv && ["tv", "TV Shows"],
  ].filter(Boolean);

  return (
    <div className="fade-in nf-page">
      <h1 className="nf-page-title">{g.label}</h1>
      <div className="nf-genre-chips" role="list">
        {BROWSE_GENRES.map((x) => (
          <button
            key={x.id}
            role="listitem"
            className={`nf-topbar-chip${x.id === g.id ? " active" : ""}`}
            onClick={() => onPickGenre?.({ id: x.id, kind })}
          >
            {x.label}
          </button>
        ))}
      </div>
      <div className="nf-genre-bar">
        {tabs.length > 1 ? <DetailTabs tabs={tabs} value={kind} onChange={setKind} /> : <span />}
        <div className="nf-sort" role="radiogroup" aria-label="Sort">
          {SORTS.map(([v, label]) => (
            <button key={v} role="radio" aria-checked={sort === v} className={`nf-sort-btn${sort === v ? " is-on" : ""}`} onClick={() => setSort(v)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="nf-grid">
        {items.map((it) => (
          <button key={it.id} className="nf-grid-card" onClick={() => onSelect(it)} aria-label={it.title || it.name}>
            <img src={imgUrl(it.poster_path, "w342")} alt="" loading="lazy" decoding="async" />
          </button>
        ))}
        {loading &&
          Array.from({ length: 12 }, (_, i) => <div key={"s" + i} className="nf-skeleton-card nf-grid-skel" />)}
      </div>
      {!loading && failed && (
        <p className="nf-empty">
          {t("nf.loadFailed", "Couldn't load this. Check your connection.")}{" "}
          <button
            className="nf-btn nf-btn-info"
            onClick={() => {
              setDone(false);
              setRetryTick((n) => n + 1);
            }}
          >
            {t("nf.retry", "Try again")}
          </button>
        </p>
      )}
      {!loading && !failed && items.length === 0 && <p className="nf-empty">Nothing found here.</p>}
      <div ref={sentinel} style={{ height: 1 }} />
    </div>
  );
}
