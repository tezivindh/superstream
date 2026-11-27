// JS side of the native StreamPlayer Capacitor plugin
// (android/app/src/main/java/app/superstream/player/StreamPlayerPlugin.kt).
//
// The native side owns one full-screen WebView laid over the app. It blocks
// ad hosts, reports .m3u8/.vtt requests, injects a progress + remote-control
// script into every frame (including cross-origin iframes) and handles Back.
import { registerPlugin } from "@capacitor/core";

export const StreamPlayer = registerPlugin("StreamPlayer");

// Tiny event hub so many JS listeners share one native listener per event.
const hubs = new Map();
export function onPlayerEvent(name, cb) {
  let hub = hubs.get(name);
  if (!hub) {
    hub = new Set();
    hubs.set(name, hub);
    StreamPlayer.addListener(name, (data) => {
      for (const fn of [...hub]) {
        try {
          fn(data);
        } catch (e) {
          console.error("[StreamPlayer]", name, e);
        }
      }
    });
  }
  hub.add(cb);
  return () => hub.delete(cb);
}
