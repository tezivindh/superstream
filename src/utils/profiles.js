// Netflix-style profiles. The list and the active profile are device-level;
// each profile's data lives under superstream_p_<id>_* (see storage.js).
import { PROFILE_KEYS, ACTIVE_PROFILE_KEY, isProfileKey } from "./storage";

const PREFIX = "superstream_";
const LIST_KEY = PREFIX + "profiles";
const ASK_KEY = PREFIX + "profilesAskOnStart";
const PICKED_KEY = "superstream_profilePicked"; // sessionStorage: picked this launch

export const PROFILE_COLORS = ["#e50914", "#2b7de9", "#f5a623", "#27ae60", "#8e44ad", "#e84393", "#16a085", "#7f8c8d"];

const read = (k, fallback) => {
  try {
    const raw = localStorage.getItem(k);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
};
const write = (k, v) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {}
};

export const getProfiles = () => read(LIST_KEY, []);
const saveProfiles = (list) => write(LIST_KEY, list);
export const getActiveProfileId = () => {
  try {
    return localStorage.getItem(ACTIVE_PROFILE_KEY);
  } catch {
    return null;
  }
};
export const getActiveProfile = () => {
  const id = getActiveProfileId();
  return getProfiles().find((p) => p.id === id) || null;
};

export const askOnStart = () => read(ASK_KEY, true);
export const setAskOnStart = (v) => write(ASK_KEY, !!v);

/** Show the "Who's watching?" screen this launch? */
export function needsPicker() {
  const list = getProfiles();
  if (list.length < 2 || !askOnStart()) return false;
  try {
    return !sessionStorage.getItem(PICKED_KEY);
  } catch {
    return true;
  }
}
export const markPicked = () => {
  try {
    sessionStorage.setItem(PICKED_KEY, "1");
  } catch {}
};

/** Switch profile. Reloads so every screen reads the new profile's data. */
export function switchProfile(id) {
  markPicked();
  if (id === getActiveProfileId()) return false;
  try {
    localStorage.setItem(ACTIVE_PROFILE_KEY, id);
  } catch {}
  window.location.reload();
  return true;
}

const newId = () => Math.random().toString(36).slice(2, 8);

export function createProfile({ name, color, kids }) {
  const list = getProfiles();
  const p = {
    id: newId(),
    name: String(name || "Profile").trim().slice(0, 20) || "Profile",
    color: color || PROFILE_COLORS[list.length % PROFILE_COLORS.length],
    kids: !!kids,
    pin: null,
  };
  saveProfiles([...list, p]);
  // Kids profiles: age limit 12 by default (existing age-rating filter)
  if (p.kids) write(`${PREFIX}p_${p.id}_ageLimit`, 12);
  return p;
}

export function updateProfile(id, patch) {
  const list = getProfiles().map((p) => (p.id === id ? { ...p, ...patch } : p));
  saveProfiles(list);
  if (patch.kids === true) write(`${PREFIX}p_${id}_ageLimit`, 12);
}

export function deleteProfile(id) {
  const list = getProfiles();
  if (list.length <= 1) return false; // always keep one
  saveProfiles(list.filter((p) => p.id !== id));
  try {
    Object.keys(localStorage)
      .filter((k) => k.startsWith(`${PREFIX}p_${id}_`))
      .forEach((k) => localStorage.removeItem(k));
  } catch {}
  if (getActiveProfileId() === id) {
    try {
      localStorage.setItem(ACTIVE_PROFILE_KEY, getProfiles()[0].id);
    } catch {}
    window.location.reload();
  }
  return true;
}

// ── PIN (4 digits, stored as a SHA-256 hash) ──────────────────────────────
async function hash(pin, id) {
  const data = new TextEncoder().encode(`superstream:${id}:${pin}`);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export async function setPin(id, pin) {
  updateProfile(id, { pin: pin ? await hash(pin, id) : null });
}
export async function checkPin(profile, pin) {
  if (!profile?.pin) return true;
  return (await hash(pin, profile.id)) === profile.pin;
}

/**
 * First run with profiles: create "Me" and move the existing per-person data
 * into it. Called from migrateStorage (before the app reads any data).
 */
export function migrateToProfiles() {
  if (getProfiles().length > 0) return;
  const me = { id: "me", name: "Me", color: PROFILE_COLORS[0], kids: false, pin: null };
  saveProfiles([me]);
  try {
    const keys = Object.keys(localStorage).filter((k) => k.startsWith(PREFIX));
    for (const full of keys) {
      const bare = full.slice(PREFIX.length);
      if (bare.startsWith("p_") || !isProfileKey(bare)) continue;
      localStorage.setItem(`${PREFIX}p_me_${bare}`, localStorage.getItem(full));
      localStorage.removeItem(full);
    }
    localStorage.setItem(ACTIVE_PROFILE_KEY, "me");
  } catch {}
}

export { PROFILE_KEYS };
