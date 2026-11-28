// TMDB genre ids (movie + TV) -> names, for billboard / card subtitles
// without an extra API call. TMDB keeps these ids stable.
export const GENRES = {
  28: "Action",
  12: "Adventure",
  16: "Animation",
  35: "Comedy",
  80: "Crime",
  99: "Documentary",
  18: "Drama",
  10751: "Family",
  14: "Fantasy",
  36: "History",
  27: "Horror",
  10402: "Music",
  9648: "Mystery",
  10749: "Romance",
  878: "Sci-Fi",
  10770: "TV Movie",
  53: "Thriller",
  10752: "War",
  37: "Western",
  10759: "Action & Adventure",
  10762: "Kids",
  10763: "News",
  10764: "Reality",
  10765: "Sci-Fi & Fantasy",
  10766: "Soap",
  10767: "Talk",
  10768: "War & Politics",
};

export const genreNames = (item, max = 3) =>
  (item?.genre_ids || item?.genres?.map((g) => g.id) || [])
    .map((id) => GENRES[id])
    .filter(Boolean)
    .slice(0, max);

// Browse pages: one entry per genre, with the movie and TV ids TMDB uses
// (TV merges some genres, e.g. Action & Adventure).
export const BROWSE_GENRES = [
  { id: "action", label: "Action", movie: "28", tv: "10759" },
  { id: "comedy", label: "Comedy", movie: "35", tv: "35" },
  { id: "drama", label: "Drama", movie: "18", tv: "18" },
  { id: "thriller", label: "Thriller", movie: "53", tv: "9648" },
  { id: "horror", label: "Horror", movie: "27", tv: null },
  { id: "scifi", label: "Sci-Fi & Fantasy", movie: "878|14", tv: "10765" },
  { id: "crime", label: "Crime", movie: "80", tv: "80" },
  { id: "romance", label: "Romance", movie: "10749", tv: null },
  { id: "animation", label: "Animation", movie: "16", tv: "16" },
  { id: "anime", label: "Anime", movie: "16", tv: "16", lang: "ja" },
  { id: "kdrama", label: "K-Drama", movie: null, tv: "18", lang: "ko" },
  { id: "family", label: "Family & Kids", movie: "10751", tv: "10762|10751" },
  { id: "documentary", label: "Documentary", movie: "99", tv: "99" },
  { id: "war", label: "War & History", movie: "10752|36", tv: "10768" },
  { id: "reality", label: "Reality", movie: null, tv: "10764" },
];
