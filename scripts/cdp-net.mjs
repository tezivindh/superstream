// Dev helper: reload a player page and list failed / TMDB requests.
// Usage: CDP_PAGE=<url part> node scripts/cdp-net.mjs [seconds]
const secs = +(process.argv[2] || 15);
const pages = await (await fetch("http://127.0.0.1:9222/json/list")).json();
const want = process.env.CDP_PAGE || "";
const page = pages.find((p) => !p.url.startsWith("https://localhost") && p.url.includes(want));
if (!page) {
  console.log("no page; targets:", pages.map((p) => p.url));
  process.exit(0);
}
console.log("page:", page.url);
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const reqs = new Map();
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.method === "Network.requestWillBeSent") {
    reqs.set(msg.params.requestId, { url: msg.params.request.url, method: msg.params.request.method, type: msg.params.type });
  } else if (msg.method === "Network.responseReceived") {
    const r = reqs.get(msg.params.requestId);
    if (r) r.status = msg.params.response.status;
  } else if (msg.method === "Network.loadingFailed") {
    const r = reqs.get(msg.params.requestId);
    if (r) r.error = msg.params.errorText + (msg.params.corsErrorStatus ? " CORS:" + msg.params.corsErrorStatus.corsError : "");
  }
};
const send = (method, params = {}) => ws.send(JSON.stringify({ id: ++id, method, params }));
await new Promise((r) => (ws.onopen = r));
send("Network.enable");
send("Page.reload", { ignoreCache: true });
await new Promise((r) => setTimeout(r, secs * 1000));
for (const r of reqs.values()) {
  if (r.error || /tmdb|themoviedb/.test(r.url) || (r.status && r.status >= 400))
    console.log(`${r.method} ${r.status ?? "-"} ${r.error ?? ""} ${r.type} ${r.url.slice(0, 110)}`);
}
console.log("total requests:", reqs.size);
ws.close();
