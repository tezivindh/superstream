// Platform detection shared by the whole renderer.
//
// "electron" – desktop build, window.electron comes from preload.js
// "android"  – Capacitor build (phone or TV), window.electron is the shim
//              installed by ./androidShim.js
import { Capacitor } from "@capacitor/core";

export const isAndroid =
  Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";

export const isElectron = !isAndroid && !!window.electron;

export const PLATFORM = isAndroid ? "android" : isElectron ? "electron" : "web";

// Set by androidShim.js once the native side answers; read lazily.
export function isTV() {
  return document.documentElement.classList.contains("tv");
}

// Shortcut modifier shown in labels: ⌘ on macOS, Ctrl elsewhere (both work).
export const MOD_KEY =
  typeof navigator !== "undefined" && /Mac/i.test(navigator.platform || "")
    ? "⌘"
    : "Ctrl+";

// Features that only exist on some platforms. UI hides what is false.
export const capabilities = {
  downloads: isElectron,
  externalPlayer: isElectron,
  hianime: isElectron,
  discord: isElectron,
  windowControls: isElectron,
  selfUpdate: isElectron || isAndroid, // Windows installer / Android APK
  localFiles: isElectron,
  pipWindow: isElectron,
};
