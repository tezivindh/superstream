// Dev helper: drive the Android app's WebView over Chrome DevTools Protocol.
// Usage: adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>
//        node scripts/cdp.mjs eval "<js expression>"
//        node scripts/cdp.mjs shot out.png
import fs from "node:fs";

const [cmd, arg] = process.argv.slice(2);
const pages = await (await fetch(`http://127.0.0.1:${process.env.CDP_PORT || 9222}/json/list`)).json();
const want = process.env.CDP_PAGE || "https://localhost";
const page = pages.find((p) => p.url.includes(want)) || pages[0];
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  }
};
const send = (method, params = {}) =>
  new Promise((res) => {
    const i = ++id;
    pending.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
await new Promise((r) => (ws.onopen = r));

if (cmd === "eval") {
  const r = await send("Runtime.evaluate", {
    expression: arg,
    awaitPromise: true,
    returnByValue: true,
  });
  console.log(JSON.stringify(r.result?.result?.value ?? r.result, null, 2));
} else if (cmd === "shot") {
  const r = await send("Page.captureScreenshot", { format: "png" });
  if (!r.result?.data) console.log(JSON.stringify(r));
  else fs.writeFileSync(arg, Buffer.from(r.result.data, "base64"));
}
ws.close();
