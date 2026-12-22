export async function search({ tmdbId, mediaType, season, episode, languages, subdlApiKey, wyzieApiKey, provider }, fetchWithTimeout) {
  if (!/^[1-9]\d*$/.test(String(tmdbId))) return {ok:false,error:"Missing TMDB ID"};
  if (mediaType === "tv" && (season == null || episode == null))
    return {ok:false,error:"Select an episode first"};
  function toSubDLLang(lang) {
    if (!lang) return "";
    return lang.split("-")[0].toUpperCase();
  }

  async function searchSubDL() {
    try {
      const params = new URLSearchParams({
        api_key: subdlApiKey,
        tmdb_id: String(tmdbId),
        type: mediaType === "tv" ? "tv" : "movie",
        subs_per_page: "30",
      });
      if (mediaType === "tv" && season != null)
        params.set("season_number", String(season));
      if (mediaType === "tv" && episode != null)
        params.set("episode_number", String(episode));
      if (languages) params.set("languages", toSubDLLang(languages));

      const res = await fetchWithTimeout(
        `https://api.subdl.com/api/v1/subtitles?${params}`,
        { headers: { "User-Agent": "Superstream" } },
        12000,
      );
      if (!res.ok) {

        return {
          ok: false,
          error: `SubDL error ${res.status}`,
        };
      }
      const data = await res.json();
      if (!data.status)
        return { ok: false, error: "SubDL returned no results" };
      const results = (data.subtitles || []).map((s) => ({
        file_id: `subdl_${s.sd_id}_${encodeURIComponent(s.url)}`,
        file_name: s.name || s.release_name || "",
        language: (s.lang || "").toLowerCase(),
        release: s.release_name || s.name || "",
        uploader: s.author || "SubDL",
        download_count: s.downloads || 0,
        hearing_impaired: !!s.hi,
        ai_translated: false,
        machine_translated: false,
        ratings: 0,
        fps: null,
        from_trusted: false,
        via_subdl: true,
      }));
      if (results.length === 0)
        return { ok: false, error: "SubDL: no results" };
      return { ok: true, results, via_subdl: true };
    } catch (e) {
      const msg =
        e.name === "AbortError"
          ? "SubDL timed out, server may be temporarily unavailable"
          : "Could not reach the subtitle provider";
      return { ok: false, error: msg };
    }
  }

  async function searchWyzie() {
    try {
      const params = new URLSearchParams({
        id: String(tmdbId),
        format: "srt",
      });
      if (languages) params.set("language", languages);
      if (mediaType === "tv" && season != null)
        params.set("season", String(season));
      if (mediaType === "tv" && episode != null)
        params.set("episode", String(episode));

      params.set("key", wyzieApiKey.trim());

      const baseUrl = "https://sub.wyzie.io/search";

      const res = await fetchWithTimeout(`${baseUrl}?${params}`, {}, 12000);
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          return {
            ok: false,
            error: `Wyzie API key invalid or expired (${res.status})`,
            wyzie_auth_error: true,
          };
        }
        return { ok: false, error: `Wyzie error ${res.status}` };
      }
      const data = await res.json();
      const results = (Array.isArray(data) ? data : [])
        .filter((r) => r.url)
        .map((r, i) => {
          const rawUrl = r.url || "";
          const fullUrl = rawUrl.startsWith("http")
            ? rawUrl
            : `https://sub.wyzie.io${rawUrl.startsWith("/") ? "" : "/"}${rawUrl}`;
          const release = typeof r.release === "string" ? r.release : "";
          const displayName =
            r.fileName || release || r.display_name ||
            r.name ||
            r.release_name ||
            r.title ||
            r.SubFileName ||
            "";
          const lang = (r.language || "").toUpperCase();
          const hiTag = r.isHearingImpaired ? " [HI]" : "";
          const aiTag = r.isAiTranslated ? " [AI]" : "";
          const src = r.source ? ` · ${r.source}` : "";
          const fallback = `${lang} subtitle${hiTag}${aiTag}${src} #${i + 1}`;
          return {
            file_id: `wyzie_${i}_${encodeURIComponent(fullUrl)}`,
            direct_url: fullUrl,
            file_name: displayName || fallback,
            language: r.language || "",
            release: release || displayName || fallback,
            uploader: "Wyzie",
            download_count: Number(r.downloadCount) || 0,
            hearing_impaired: !!r.isHearingImpaired,
            ai_translated: !!(r.ai || r.isAiTranslated),
            machine_translated: !!r.machine,
            ratings: 0,
            fps: null,
            from_trusted: false,
            via_wyzie: true,
            original_source: r.source || "",
          };
        });
      if (results.length === 0)
        return { ok: false, error: "Wyzie: no results" };
      return { ok: true, results, via_wyzie: true };
    } catch (e) {
      const msg =
        e.name === "AbortError"
          ? "Subtitle service timed out, it may be temporarily down. Try adding a free SubDL API key in Settings for reliable results."
          : "Could not reach the subtitle provider";
      return { ok: false, error: msg };
    }
  }
  const providers = [];
  if (subdlApiKey) providers.push(searchSubDL);
  if (wyzieApiKey) providers.push(searchWyzie);
  if (!providers.length) return {ok:false,wyzie_auth_error:true,error:"Add a free Wyzie or SubDL key in Settings → Subtitles."};
  if (provider === "Wyzie") providers.reverse();
  const errors = [];
  let authError = false;
  for (const query of providers) {
    const result = await query();
    if (result.ok) return result;
    if (result.wyzie_auth_error) authError = true;
    errors.push(result.error);
  }
  return {ok:false,error:errors.join(" · "),wyzie_auth_error:authError};
}
