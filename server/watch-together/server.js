// Superstream Watch Together relay.
//
// Keeps rooms in memory and relays small sync messages (play / pause / seek /
// episode / chat / reactions) between the people in a room. No video ever
// passes through here: every viewer streams from their own chosen server.
//
//   PORT=8787 node server.js        (put Caddy/nginx with HTTPS in front)
//
// Protocol (JSON over WebSocket, path /ws):
//   → {t:"create", name}                    ← {t:"joined", code, you, host, members, state}
//   → {t:"join", code, name}                ← same, or {t:"error", msg}
//   → {t:"state", playing, time, key}       host (or anyone in "shared" rooms)
//   → {t:"chat", text} | {t:"react", emoji} | {t:"content", key, title, ...}
//   → {t:"mode", shared}                    host only
//   ← {t:"state", playing, time, key, at, by}  at = server ms (for drift)
//   ← {t:"presence", members, host} | {t:"chat", ...} | {t:"react", ...}
"use strict";

const http = require("http");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

const PORT = Number(process.env.PORT) || 8787;
const ROOM_TTL_MS = 30 * 60 * 1000; // empty rooms live 30 min
const MAX_ROOM = 20; // people per room
const MAX_MSG = 2048; // bytes
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ"; // no I/O to avoid confusion

/** code -> { code, host, shared, members: Map<id,{id,name,ws}>, state, content, emptySince } */
const rooms = new Map();

const newCode = () => {
  for (;;) {
    let c = "";
    for (let i = 0; i < 6; i++) c += ALPHABET[crypto.randomInt(ALPHABET.length)];
    if (!rooms.has(c)) return c;
  }
};
const clean = (s, max) => String(s ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, max);
const send = (ws, msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
const members = (room) => [...room.members.values()].map(({ id, name }) => ({ id, name }));
const broadcast = (room, msg, except) => {
  for (const m of room.members.values()) if (m.ws !== except) send(m.ws, msg);
};

function join(ws, room, name) {
  if (room.members.size >= MAX_ROOM) return send(ws, { t: "error", msg: "Room is full" });
  const id = crypto.randomUUID();
  ws.member = { id, name: clean(name, 24) || "Guest", ws, room };
  room.members.set(id, ws.member);
  room.emptySince = null;
  if (!room.host) room.host = id;
  send(ws, {
    t: "joined",
    code: room.code,
    you: id,
    host: room.host,
    shared: room.shared,
    members: members(room),
    state: room.state,
    content: room.content,
  });
  broadcast(room, { t: "presence", members: members(room), host: room.host, joined: ws.member.name }, ws);
}

function leave(ws) {
  const m = ws.member;
  if (!m) return;
  const room = m.room;
  room.members.delete(m.id);
  ws.member = null;
  if (room.host === m.id) room.host = room.members.keys().next().value || null;
  if (room.members.size === 0) room.emptySince = Date.now();
  else broadcast(room, { t: "presence", members: members(room), host: room.host, left: m.name });
}

const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
  }
  res.writeHead(404).end();
});

const wss = new WebSocketServer({ server, path: "/ws", maxPayload: MAX_MSG });

wss.on("connection", (ws) => {
  ws.isAlive = true;
  ws.on("pong", () => (ws.isAlive = true));
  ws.on("close", () => leave(ws));
  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    const m = ws.member;
    switch (msg.t) {
      case "create": {
        if (m) leave(ws);
        const code = newCode();
        const room = { code, host: null, shared: false, members: new Map(), state: null, content: null, emptySince: null };
        rooms.set(code, room);
        return join(ws, room, msg.name);
      }
      case "join": {
        if (m) leave(ws);
        const room = rooms.get(clean(msg.code, 6).toUpperCase());
        if (!room) return send(ws, { t: "error", msg: "Room not found" });
        return join(ws, room, msg.name);
      }
      case "leave":
        return leave(ws);
      case "ping":
        return send(ws, { t: "pong", at: Date.now(), echo: msg.echo });
    }
    if (!m) return;
    const room = m.room;
    const canControl = room.shared || room.host === m.id;
    switch (msg.t) {
      case "state":
        if (!canControl) return;
        room.state = {
          playing: !!msg.playing,
          time: Math.max(0, Number(msg.time) || 0),
          key: clean(msg.key, 80),
          at: Date.now(),
          by: m.name,
        };
        return broadcast(room, { t: "state", ...room.state }, ws);
      case "content":
        if (!canControl) return;
        room.content = {
          key: clean(msg.key, 80),
          title: clean(msg.title, 120),
          type: msg.type === "tv" ? "tv" : "movie",
          id: Number(msg.id) || 0,
          season: msg.season == null ? null : Number(msg.season),
          episode: msg.episode == null ? null : Number(msg.episode),
          by: m.name,
        };
        return broadcast(room, { t: "content", ...room.content }, ws);
      case "mode":
        if (room.host !== m.id) return;
        room.shared = !!msg.shared;
        return broadcast(room, { t: "mode", shared: room.shared });
      case "chat": {
        const text = clean(msg.text, 300);
        if (text) broadcast(room, { t: "chat", from: m.name, id: m.id, text, at: Date.now() });
        return;
      }
      case "react": {
        const emoji = clean(msg.emoji, 8);
        if (emoji) broadcast(room, { t: "react", from: m.name, emoji });
        return;
      }
    }
  });
});

// Drop dead connections; expire empty rooms.
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
  const now = Date.now();
  for (const [code, room] of rooms)
    if (room.emptySince && now - room.emptySince > ROOM_TTL_MS) rooms.delete(code);
}, 30_000);

server.listen(PORT, () => console.log(`Watch Together relay on :${PORT}`));
