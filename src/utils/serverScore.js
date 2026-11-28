// Smart server pick: learn which servers actually play, on this device.
//   serverStats   {[sourceId]: {ok, fail, lastOk, lastFail}}
//   titleSource   {[titleKey]: {id, ts}}  last server that worked per title
// Device-level (not per profile): server reliability is about the network.
import { storage } from "./storage";

// "4K" / "2K" / "HD" from the quality probe (written by the native player)
export function qualityBadge(sourceId) {
  const h = (storage.get("qualityProbe") || {})[sourceId]?.maxHeight || 0;
  return h >= 2000 ? "4K" : h >= 1400 ? "2K" : h >= 700 ? "HD" : null;
}

const STATS_KEY = "serverStats";
const TITLE_KEY = "titleSource";
const MAX_TITLES = 300;

const stats = () => storage.get(STATS_KEY) || {};

export function recordServerResult(sourceId, ok, titleKey) {
  if (!sourceId) return;
  const all = stats();
  const s = all[sourceId] || { ok: 0, fail: 0 };
  if (ok) {
    s.ok += 1;
    s.lastOk = Date.now();
  } else {
    s.fail += 1;
    s.lastFail = Date.now();
  }
  // decay old history so a server that recovers isn't punished forever
  if (s.ok + s.fail > 40) {
    s.ok = Math.round(s.ok * 0.75);
    s.fail = Math.round(s.fail * 0.75);
  }
  all[sourceId] = s;
  storage.set(STATS_KEY, all);

  if (ok && titleKey) {
    const titles = storage.get(TITLE_KEY) || {};
    titles[titleKey] = { id: sourceId, ts: Date.now() };
    const keys = Object.keys(titles);
    if (keys.length > MAX_TITLES)
      keys.sort((a, b) => titles[a].ts - titles[b].ts).slice(0, keys.length - MAX_TITLES).forEach((k) => delete titles[k]);
    storage.set(TITLE_KEY, titles);
  }
}

/** 0..1, 0.5 when unknown (Laplace-smoothed success rate). */
export function serverScore(sourceId) {
  const s = stats()[sourceId];
  if (!s) return 0.5;
  return (s.ok + 1) / (s.ok + s.fail + 2);
}

const qualityBonus = (id) => ({ "4K": 0.08, "2K": 0.05, HD: 0.02 })[qualityBadge(id)] || 0;

/** Candidate ids ordered best first (score, then quality). */
export function rankServers(ids) {
  return [...ids].sort((a, b) => serverScore(b) + qualityBonus(b) - (serverScore(a) + qualityBonus(a)));
}

/**
 * Server to start with for a title:
 *  1. the one that last worked for this title
 *  2. the user's default, unless it keeps failing here
 *  3. the most reliable one
 */
export function pickBestServer(titleKey, ids, preferred) {
  const last = (storage.get(TITLE_KEY) || {})[titleKey]?.id;
  if (last && ids.includes(last)) return last;
  if (preferred && ids.includes(preferred) && serverScore(preferred) >= 0.35) return preferred;
  return rankServers(ids)[0] || preferred;
}

/** Badge text for pickers: quality + "Works best" for the top server. */
export function serverBadges(ids) {
  const best = rankServers(ids).find((id) => (stats()[id]?.ok || 0) >= 2);
  return Object.fromEntries(
    ids.map((id) => [id, [qualityBadge(id), id === best ? "Works best" : null].filter(Boolean).join(" · ") || null]),
  );
}
