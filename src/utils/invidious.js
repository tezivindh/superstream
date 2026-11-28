// Invidious (privacy-friendly YouTube frontend) helpers, shared by the
// trailer modal and the muted trailer previews.
import { storage } from "./storage";

export const DEFAULT_INVIDIOUS_BASE = "https://inv.nadeko.net";

export const FALLBACK_INSTANCES = [
  "https://invidious.privacyredirect.com",
  "https://inv.tux.pizza",
  "https://yt.cdaut.de",
  "https://invidious.lunar.icu",
  "https://invidious.protokolla.fi",
  "https://invidious.nerdvpn.de",
  "https://iv.melmac.space",
  "https://invidious.perennialte.ch",
];

export function getInvidiousBase() {
  return (storage.get("invidiousBase") || DEFAULT_INVIDIOUS_BASE).replace(/\/$/, "");
}

export const instanceOrder = () => [
  getInvidiousBase(),
  ...FALLBACK_INSTANCES.filter((i) => i !== getInvidiousBase()),
];

const streamCache = new Map(); // youtube key -> url | null

/**
 * Direct, muted-playable MP4 URL for a YouTube trailer, proxied through the
 * Invidious instance (local=true) so it isn't IP-locked or blocked by CORS.
 * Tries the user's instance first, then the fallbacks. null if none work.
 */
export async function getTrailerStream(key) {
  if (!key) return null;
  if (streamCache.has(key)) return streamCache.get(key);
  for (const base of instanceOrder().slice(0, 4)) {
    try {
      const res = await fetch(`${base}/api/v1/videos/${encodeURIComponent(key)}?fields=formatStreams`, {
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) continue;
      const data = await res.json();
      const streams = Array.isArray(data?.formatStreams) ? data.formatStreams : [];
      // muxed mp4: 22 = 720p, 18 = 360p
      const pick = streams.find((s) => String(s.itag) === "22") || streams.find((s) => String(s.itag) === "18");
      if (!pick) continue;
      const url = `${base}/latest_version?id=${encodeURIComponent(key)}&itag=${pick.itag}&local=true`;
      streamCache.set(key, url);
      return url;
    } catch {
      // next instance
    }
  }
  streamCache.set(key, null);
  return null;
}

/** Previews allowed right now? Setting: on | wifi | off. */
export function trailerPreviewsAllowed(defaultMode) {
  const mode = storage.get("trailerPreview") ?? defaultMode;
  if (mode === "off") return false;
  if (mode === "wifi") {
    const c = navigator.connection;
    if (c && (c.type === "cellular" || c.saveData)) return false;
  }
  return true;
}
