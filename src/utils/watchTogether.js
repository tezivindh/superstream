// Watch Together client: one connection to the sync relay
// (server/watch-together), shared by the whole app. Rooms only carry
// play/pause/seek, what's being watched, chat and reactions. Video always
// streams from each viewer's own server.
import { useSyncExternalStore } from "react";
import { storage } from "./storage";

export const WT_SERVER_KEY = "wtServer"; // e.g. wss://watch.example.com/ws
export const WT_NAME_KEY = "wtName";

let ws = null;
let retry = 0;
let retryTimer = null;
let pingTimer = null;
let wantRoom = null; // { code?, name } to (re)join after reconnects
const listeners = new Set();
const handlers = new Map(); // type -> Set(fn)

let snap = {
  status: "idle", // idle | connecting | connected | error
  error: null,
  code: null,
  you: null,
  host: null,
  shared: false,
  members: [],
  content: null,
  chat: [],
  clockOffset: 0, // serverNow - localNow (ms)
};

const set = (patch) => {
  snap = { ...snap, ...patch };
  listeners.forEach((l) => l());
};
const emit = (type, msg) => handlers.get(type)?.forEach((fn) => fn(msg));

export const wt = {
  get: () => snap,
  subscribe(l) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  on(type, fn) {
    if (!handlers.has(type)) handlers.set(type, new Set());
    handlers.get(type).add(fn);
    return () => handlers.get(type).delete(fn);
  },
  canControl: () => !!snap.code && (snap.shared || snap.host === snap.you),
  serverNow: () => Date.now() + snap.clockOffset,

  create(name) {
    wantRoom = { name };
    connectAnd({ t: "create", name });
  },
  join(code, name) {
    wantRoom = { code: String(code).trim().toUpperCase(), name };
    connectAnd({ t: "join", code: wantRoom.code, name });
  },
  leave() {
    wantRoom = null;
    rawSend({ t: "leave" });
    close();
    set({ status: "idle", code: null, you: null, host: null, members: [], content: null, chat: [], error: null });
  },
  sendState(playing, time, key) {
    rawSend({ t: "state", playing, time, key });
  },
  sendContent(content) {
    rawSend({ t: "content", ...content });
  },
  setShared(shared) {
    rawSend({ t: "mode", shared });
  },
  chat(text) {
    const msg = String(text || "").trim();
    if (!msg) return;
    rawSend({ t: "chat", text: msg });
    set({ chat: [...snap.chat, { from: "You", text: msg, at: Date.now(), mine: true }].slice(-100) });
  },
  react(emoji) {
    rawSend({ t: "react", emoji });
    emit("react", { from: "You", emoji });
  },
};

export const useWatchTogether = () => useSyncExternalStore(wt.subscribe, wt.get);

function rawSend(msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}

function close() {
  clearTimeout(retryTimer);
  clearInterval(pingTimer);
  if (ws) {
    ws.onclose = null;
    try {
      ws.close();
    } catch {}
  }
  ws = null;
}

function connectAnd(first) {
  const url = (storage.get(WT_SERVER_KEY) || "").trim();
  if (!/^wss?:\/\//i.test(url)) {
    set({ status: "error", error: "Set the Watch Together server address first." });
    return;
  }
  close();
  set({ status: "connecting", error: null });
  let sock;
  try {
    sock = new WebSocket(url);
  } catch {
    set({ status: "error", error: /^ws:/i.test(url) && location.protocol === "https:" ? "Use a secure wss:// server address." : "That server address isn't valid." });
    return;
  }
  ws = sock;
  sock.onopen = () => {
    retry = 0;
    sock.send(JSON.stringify(first));
    const ping = () => sock.send(JSON.stringify({ t: "ping", echo: Date.now() }));
    ping();
    pingTimer = setInterval(ping, 20000);
  };
  sock.onmessage = (ev) => {
    let m;
    try {
      m = JSON.parse(ev.data);
    } catch {
      return;
    }
    switch (m.t) {
      case "joined":
        wantRoom = { code: m.code, name: wantRoom?.name };
        set({
          status: "connected",
          code: m.code,
          you: m.you,
          host: m.host,
          shared: m.shared,
          members: m.members,
          content: m.content,
        });
        if (m.state) emit("state", m.state);
        break;
      case "pong": {
        // offset = server time - midpoint of our round trip
        const now = Date.now();
        set({ clockOffset: m.at - (m.echo + now) / 2 });
        break;
      }
      case "presence":
        set({ members: m.members, host: m.host });
        emit("presence", m);
        break;
      case "mode":
        set({ shared: m.shared });
        break;
      case "content":
        set({ content: m });
        emit("content", m);
        break;
      case "state":
        emit("state", m);
        break;
      case "chat":
        set({ chat: [...snap.chat, m].slice(-100) });
        emit("chat", m);
        break;
      case "react":
        emit("react", m);
        break;
      case "error":
        set({ status: "error", error: m.msg });
        wantRoom = null;
        close();
        break;
    }
  };
  sock.onclose = () => {
    clearInterval(pingTimer);
    if (!wantRoom) return;
    // Reconnect and rejoin the same room (network blips, app resumed)
    set({ status: "connecting" });
    const delay = Math.min(15000, 1000 * 2 ** retry++);
    retryTimer = setTimeout(() => {
      const again = wantRoom?.code
        ? { t: "join", code: wantRoom.code, name: wantRoom.name }
        : { t: "create", name: wantRoom?.name };
      connectAnd(again);
    }, delay);
  };
}
