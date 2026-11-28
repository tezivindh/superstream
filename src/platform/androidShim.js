// Android (Capacitor) implementation of the window.electron bridge that the
// desktop preload.js normally provides. Imported first in main.jsx so every
// module that reads window.electron at load time sees it.
//
// Implemented: secure storage, app info, links, notifications, zoom, the
// player bridge (m3u8/subtitle capture, progress, block stats) and resets.
// Desktop-only features (downloads, mpv/VLC, HiAnime, Discord, updater
// installer, PiP pop-out window, window controls) resolve to harmless empty
// values; their UI is hidden via `capabilities` in ./index.js.
import { Capacitor } from "@capacitor/core";

const isAndroidRuntime =
  Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";

if (isAndroidRuntime && !window.electron) {
  const { App } = await import("@capacitor/app");
  const { Preferences } = await import("@capacitor/preferences");
  const { Browser } = await import("@capacitor/browser");
  const { LocalNotifications } = await import("@capacitor/local-notifications");
  const { StreamPlayer, onPlayerEvent } = await import("./nativePlayer");
  const { registerPlugin } = await import("@capacitor/core");
  const AppUpdater = registerPlugin("AppUpdater");

  document.documentElement.classList.add("android");
  try {
    const { tv } = await StreamPlayer.getDeviceInfo();
    if (tv) document.documentElement.classList.add("tv");
  } catch {}
  // Phones/tablets get the touch layout (netflix.css html.phone rules)
  if (!document.documentElement.classList.contains("tv"))
    document.documentElement.classList.add("phone");

  const appInfo = await App.getInfo().catch(() => ({ version: "0.0.0" }));

  // Handle-based listener helpers matching preload.js (on* returns a handle
  // that off* accepts).
  const subscribe = (event, map = (d) => d) => {
    const on = (cb) => {
      const off = onPlayerEvent(event, (d) => cb(map(d)));
      return { off };
    };
    const off = (h) => h?.off?.();
    return [on, off];
  };
  const noopOn = () => null;
  const noopOff = () => {};

  // Block stats: counts persisted in localStorage, live batches from native.
  const BS_KEY = "superstream_blockStatsNative";
  const readBlockStats = () => {
    try {
      return JSON.parse(localStorage.getItem(BS_KEY)) || { total: 0, domains: {} };
    } catch {
      return { total: 0, domains: {} };
    }
  };
  onPlayerEvent("blocked", ({ host }) => {
    const s = readBlockStats();
    s.total += 1;
    s.domains[host] = (s.domains[host] || 0) + 1;
    localStorage.setItem(BS_KEY, JSON.stringify(s));
  });
  const [onBlockedUpdate, offBlockedUpdate] = subscribe("blocked", ({ host }) => ({
    total: 1,
    domains: { [host]: 1 },
  }));

  const [onM3u8Found, offM3u8Found] = subscribe("m3u8", (d) => d.url);
  // Same heuristic as extractSubtitleLang() in src/ipc/subtitles.js
  const extractSubtitleLang = (url) => {
    try {
      const u = new URL(url);
      for (const param of ["lang", "language", "locale", "sub", "l"]) {
        const v = u.searchParams.get(param);
        if (v && v.length >= 2 && v.length <= 20) return v.toLowerCase();
      }
      const segments = u.pathname.split("/").filter(Boolean);
      const fileMatch = (segments[segments.length - 1] || "").match(
        /[._-]([a-z]{2,3})[._-]?(vtt|srt|ass)?$/i,
      );
      if (fileMatch) return fileMatch[1].toLowerCase();
      for (const seg of segments.slice(0, -1)) {
        if (/^[a-z]{2,3}(-[A-Z]{2})?$/.test(seg)) return seg.toLowerCase();
      }
    } catch {}
    return "unknown";
  };
  const [onSubtitleFound, offSubtitleFound] = subscribe("subtitle", (d) => ({
    url: d.url,
    lang: extractSubtitleLang(d.url),
  }));

  // Clean Chrome-like UA: drop the WebView markers ("; wv", "Version/4.0").
  const cleanUserAgent = navigator.userAgent
    .replace(/;\s*wv\)/, ")")
    .replace(/\s*Version\/[\d.]+/, "");

  const unavailable = async () => ({
    ok: false,
    error: "Not available on Android",
  });

  const bridge = {
    cleanUserAgent,

    // Player bridge
    onM3u8Found,
    offM3u8Found,
    onSubtitleFound,
    offSubtitleFound,
    queryVideoProgress: async () => {
      try {
        const p = await StreamPlayer.getProgress();
        return p && p.duration > 0 ? p : null;
      } catch {
        return null;
      }
    },
    playerStopped: () => {
      StreamPlayer.close().catch(() => {});
    },
    onWebviewEnterFullscreen: noopOn,
    offWebviewEnterFullscreen: noopOff,
    onWebviewLeaveFullscreen: noopOn,
    offWebviewLeaveFullscreen: noopOff,
    onBlockedUpdate,
    offBlockedUpdate,
    getBlockStats: async () => readBlockStats(),

    // In-app updates (GitHub release APK -> system installer)
    detectUpdateFormat: async () => "apk",
    downloadAndInstallUpdate: async ({ url, format }) => {
      if (format !== "apk") return { ok: false, error: "Invalid format" };
      try {
        await AppUpdater.downloadAndInstall({ url });
        return { ok: true };
      } catch (e) {
        return { ok: false, error: e?.message || "Update failed" };
      }
    },
    cancelUpdate: () => AppUpdater.cancel().catch(() => {}),
    onUpdateProgress: (cb) => {
      const h = AppUpdater.addListener("progress", cb);
      return { off: () => h.then((x) => x.remove()) };
    },
    offUpdateProgress: (h) => h?.off?.(),

    // Secure storage (API keys)
    secureGet: async (key) => {
      const { value } = await Preferences.get({ key: `secure_${key}` });
      return value ?? null;
    },
    secureSet: async (key, value) => {
      if (!value) await Preferences.remove({ key: `secure_${key}` });
      else await Preferences.set({ key: `secure_${key}`, value: String(value) });
      return true;
    },

    // App / system
    getPlatform: async () => "android",
    getAppVersion: async () => appInfo.version,
    openExternal: async (url) => {
      await Browser.open({ url });
      return true;
    },
    showNotification: async ({ title, body }) => {
      try {
        const perm = await LocalNotifications.checkPermissions();
        if (perm.display !== "granted") {
          const req = await LocalNotifications.requestPermissions();
          if (req.display !== "granted") return;
        }
        await LocalNotifications.schedule({
          notifications: [{ id: Date.now() % 2147483647, title, body: body || "" }],
        });
      } catch {}
    },
    setZoomFactor: (f) => {
      document.documentElement.style.zoom = String(f || 1);
    },
    quitApp: () => App.exitApp(),

    // Cache / reset
    getCacheSize: async () => ({ bytes: 0 }),
    clearAppCache: async () => {
      await StreamPlayer.clearData({ cookies: false }).catch(() => {});
      return { ok: true };
    },
    clearWatchData: async () => {
      await StreamPlayer.clearData({ cookies: true }).catch(() => {});
      return { ok: true };
    },
    resetApp: async () => {
      await StreamPlayer.clearData({ cookies: true }).catch(() => {});
      await Preferences.clear();
      localStorage.removeItem(BS_KEY);
      return { ok: true };
    },

    // Desktop-only, resolved to empty values
    getDownloads: async () => [],
    getDownloadsSize: async () => ({ bytes: 0 }),
    scanDirectory: async () => [],
    fileExists: async () => false,
    pickFolder: async () => null,
    checkDownloader: async () => ({ ok: false }),
    getScheduledBackupSettings: async () => ({ enabled: false }),
    searchSubtitles: unavailable,
    resolveHiAnime: unavailable,
    windowIsMaximized: async () => false,
    getPipWebContentsId: async () => null,
  };

  // Anything not listed: on*/off* are no-op listeners, everything else is an
  // async function resolving to null, so un-gated call sites never throw.
  window.electron = new Proxy(bridge, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop !== "string") return undefined;
      if (/^on[A-Z]/.test(prop)) return noopOn;
      if (/^off[A-Z]/.test(prop)) return noopOff;
      return async () => null;
    },
    has: () => true,
  });
}
