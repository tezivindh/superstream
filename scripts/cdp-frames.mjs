// Dev helper: evaluate an expression in every frame (incl. cross-origin
// iframes) of a player page. Usage: CDP_PAGE=<url part> node scripts/cdp-frames.mjs "<expr>"
const expr = process.argv[2];
const pages = await (await fetch("http://127.0.0.1:9222/json/list")).json();
const want = process.env.CDP_PAGE || "";
const page = pages.find((p) => !p.url.startsWith("https://localhost") && p.url.includes(want));
if (!page) {
  console.log("no player page");
  process.exit(0);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const contexts = [];
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.method === "Runtime.executionContextCreated") contexts.push(msg.params.context);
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
await send("Runtime.enable");
await new Promise((r) => setTimeout(r, 800));
for (const c of contexts) {
  if (!c.auxData?.isDefault) continue;
  const r = await send("Runtime.evaluate", {
    expression: expr,
    contextId: c.id,
    returnByValue: true,
    awaitPromise: false,
    timeout: 3000,
  });
  console.log(c.origin, "=>", JSON.stringify(r.result?.result?.value ?? r.result?.exceptionDetails?.text));
}
ws.close();
