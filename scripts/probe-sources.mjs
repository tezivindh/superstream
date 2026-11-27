// Dev helper: open each player source in the Android app's native player and
// report what it streams (HLS playlists seen, best resolution in the master
// playlist, video duration). Needs the app running with DevTools forwarded:
//   sh scripts/dev-attach.sh && node scripts/probe-sources.mjs [tmdbId]
import fs from "node:fs";

const tmdb = process.argv[2] || "550";
const api = fs.readFileSync(new URL("../src/utils/api.js", import.meta.url), "utf8");
const sources = [...api.matchAll(/id: "(\w+)"[\s\S]*?movieUrl: \(id\) =>\s*`([^`]+)`/g)]
  .map((m) => [m[1], m[2].replace("${id}", tmdb)])
  .filter(([id]) => id !== "kinohub" && id !== "hianime"); // need other ids

const pages = await (await fetch("http://127.0.0.1:9222/json/list")).json();
const page = pages.find((p) => p.url.includes("https://localhost")) || pages[0];
const ws = new WebSocket(page.webSocketDebuggerUrl);
let n = 0;
const pending = new Map();
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  pending.get(msg.id)?.(msg);
  pending.delete(msg.id);
};
await new Promise((r) => (ws.onopen = r));
const evalJs = (expression) =>
  new Promise((res) => {
    const id = ++n;
    pending.set(id, (m) => res(m.result?.result?.value));
    ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
  });

async function bestVariant(url, referer) {
  try {
    const r = await fetch(url, { headers: { Referer: referer, Origin: new URL(referer).origin } });
    const txt = await r.text();
    if (!txt.startsWith("#EXTM3U")) return `HTTP ${r.status}, not a playlist`;
    const res = [...txt.matchAll(/RESOLUTION=(\d+)x(\d+)/g)].map((m) => +m[2]);
    if (!res.length) return "media playlist (single quality)";
    return `variants: ${[...new Set(res)].sort((a, b) => b - a).map((h) => h + "p").join(", ")}`;
  } catch (e) {
    return "fetch failed: " + e.message;
  }
}

for (const [id, url] of sources) {
  const r = await evalJs(`(async () => {
    const P = Capacitor.Plugins.StreamPlayer;
    const seen = [];
    const h = await P.addListener("m3u8", (d) => seen.push(d.url));
    await P.open({ url: ${JSON.stringify(url)} });
    await new Promise((r) => setTimeout(r, 25000));
    const p = await P.getProgress();
    h.remove();
    await P.close();
    return { seen, duration: p.duration || 0 };
  })()`);
  const first = r?.seen?.[0];
  const quality = first ? await bestVariant(first, url) : "-";
  console.log(`${id.padEnd(11)} video=${r?.duration ? Math.round(r.duration / 60) + "min" : "none"}  m3u8=${r?.seen?.length || 0}  ${quality}`);
}
ws.close();
