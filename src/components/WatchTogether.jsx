// Watch Together UI (mounted once in App):
//  - panel: server address, your name, create / join, room code, people,
//    shared control, chat, reactions, leave
//  - pill: "👥 3 · ABCDEF" while in a room (opens the panel)
//  - banner: what the host is watching, with Open
//  - toasts for room events (desktop / phone pages; the native player
//    shows its own)
// Open from anywhere with: window.dispatchEvent(new Event("superstream:wt-open"))
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { storage } from "../utils/storage";
import { wt, useWatchTogether, WT_SERVER_KEY, WT_NAME_KEY } from "../utils/watchTogether";
import { getActiveProfile } from "../utils/profiles";
import qrcode from "qrcode-generator";

/** app.superstream://join/CODE?s=<server> – opens the app and joins. */
export const joinLink = (code) => {
  const server = storage.get(WT_SERVER_KEY) || "";
  return `app.superstream://join/${code}${server ? "?s=" + encodeURIComponent(server) : ""}`;
};

function JoinQr({ text }) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  // SVG markup generated locally from our own link text
  return (
    <div
      className="wt-qr"
      role="img"
      aria-label="QR code to join this room"
      dangerouslySetInnerHTML={{ __html: qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true }) }}
    />
  );
}

const REACTIONS = ["😂", "😮", "❤️", "👏", "🔥", "😢"];

export const openWatchTogether = () =>
  window.dispatchEvent(new Event("superstream:wt-open"));

export const PeopleIcon = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="9" cy="8" r="3.5" />
    <path d="M2.5 20c.6-3.4 3.3-5.5 6.5-5.5s5.9 2.1 6.5 5.5" />
    <circle cx="17" cy="9" r="2.5" />
    <path d="M17.5 14.5c2.2.3 3.6 2 4 4.5" />
  </svg>
);

export default function WatchTogether({ current, onOpenContent }) {
  const s = useWatchTogether();
  const [open, setOpen] = useState(false);
  const [toasts, setToasts] = useState([]);

  // Invite links: app.superstream://join/CODE?s=<server>
  useEffect(() => {
    const handle = (url) => {
      const m = /^app\.superstream:\/\/join\/([A-Za-z]{6})(?:\?(.*))?$/.exec(url || "");
      if (!m) return;
      const server = new URLSearchParams(m[2] || "").get("s");
      if (server && /^wss?:\/\//i.test(server) && !storage.get(WT_SERVER_KEY)) storage.set(WT_SERVER_KEY, server);
      setOpen(true);
      wt.join(m[1], storage.get(WT_NAME_KEY) || getActiveProfile()?.name || "Guest");
    };
    let sub = null;
    let h = null;
    if (window.electron?.onDeepLink) {
      window.electron.getLaunchLink?.().then(handle);
      h = window.electron.onDeepLink(handle);
    }
    import("@capacitor/core").then(({ Capacitor }) => {
      if (!Capacitor.isNativePlatform()) return;
      import("@capacitor/app").then(({ App }) => {
        App.getLaunchUrl().then((r) => r?.url && handle(r.url)).catch(() => {});
        sub = App.addListener("appUrlOpen", (e) => handle(e.url));
      });
    });
    return () => {
      if (h) window.electron?.offDeepLink?.(h);
      Promise.resolve(sub).then((s) => s?.remove?.());
    };
  }, []);

  useEffect(() => {
    const o = () => setOpen(true);
    const t = (e) => {
      const id = Math.random();
      setToasts((x) => [...x.slice(-2), { id, text: e.detail }]);
      setTimeout(() => setToasts((x) => x.filter((y) => y.id !== id)), 3500);
    };
    window.addEventListener("superstream:wt-open", o);
    window.addEventListener("superstream:wt-toast", t);
    return () => {
      window.removeEventListener("superstream:wt-open", o);
      window.removeEventListener("superstream:wt-toast", t);
    };
  }, []);

  const inRoom = !!s.code;
  const hostWatching =
    inRoom &&
    s.content &&
    s.content.id &&
    s.host !== s.you &&
    !(current && current.id === s.content.id && current.type === s.content.type)
      ? s.content
      : null;

  return (
    <>
      {inRoom && !open && (
        <button className="wt-pill" onClick={() => setOpen(true)} aria-label="Watch Together room">
          <PeopleIcon />
          <span>
            {s.members.length} · {s.code}
          </span>
          {s.status === "connecting" && <span className="wt-pill-dot" title="Reconnecting" />}
        </button>
      )}

      {hostWatching && !open && (
        <div className="wt-banner" role="status">
          <span>
            <b>{s.members.find((m) => m.id === s.host)?.name || "Host"}</b> is watching{" "}
            <b>{hostWatching.title}</b>
            {hostWatching.season != null ? ` S${hostWatching.season}:E${hostWatching.episode}` : ""}
          </span>
          <button className="nf-btn nf-btn-play wt-banner-btn" onClick={() => onOpenContent?.(hostWatching)}>
            Open
          </button>
        </div>
      )}

      {toasts.length > 0 && (
        <div className="wt-toasts" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className="wt-toast">
              {t.text}
            </div>
          ))}
        </div>
      )}

      {open &&
        createPortal(
          <div className="nf-sheet-overlay" onClick={() => setOpen(false)} data-gamepad-close="">
            <div className="nf-sheet wt-panel" role="dialog" aria-label="Watch Together" onClick={(e) => e.stopPropagation()}>
              <div className="wt-head">
                <PeopleIcon />
                <h2>Watch Together</h2>
                <button className="wt-close" onClick={() => setOpen(false)} aria-label="Close">
                  ✕
                </button>
              </div>
              {inRoom ? <Room s={s} /> : <Lobby s={s} />}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

function Lobby({ s }) {
  const [server, setServer] = useState(() => storage.get(WT_SERVER_KEY) || "");
  const [editServer, setEditServer] = useState(() => !storage.get(WT_SERVER_KEY));
  const [name, setName] = useState(() => storage.get(WT_NAME_KEY) || getActiveProfile()?.name || "");
  const [code, setCode] = useState("");
  const saveName = () => storage.set(WT_NAME_KEY, name.trim());
  const busy = s.status === "connecting";

  return (
    <div className="wt-body">
      <p className="wt-note">
        Watch in sync with friends. Everyone streams on their own device; only
        play, pause and seek are shared.
      </p>

      {editServer ? (
        <label className="wt-field">
          <span>Server address</span>
          <div className="wt-row">
            <input
              value={server}
              onChange={(e) => setServer(e.target.value)}
              placeholder="wss://watch.example.com/ws"
              inputMode="url"
              autoCapitalize="off"
              spellCheck={false}
            />
            <button
              className="nf-btn nf-btn-info"
              onClick={() => {
                storage.set(WT_SERVER_KEY, server.trim());
                setEditServer(false);
              }}
              disabled={!/^wss?:\/\/.+/i.test(server.trim())}
            >
              Save
            </button>
          </div>
        </label>
      ) : (
        <p className="wt-server">
          Server: <code>{server}</code>{" "}
          <button className="wt-link" onClick={() => setEditServer(true)}>
            Change
          </button>
        </p>
      )}

      <label className="wt-field">
        <span>Your name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} onBlur={saveName} maxLength={24} placeholder="e.g. Sam" />
      </label>

      <button
        className="nf-btn nf-btn-play wt-wide"
        disabled={busy || editServer}
        onClick={() => {
          saveName();
          wt.create(name.trim() || "Host");
        }}
      >
        {busy ? "Connecting…" : "Start a room"}
      </button>

      <div className="wt-or">or join with a code</div>
      <div className="wt-row">
        <input
          className="wt-code-input"
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 6))}
          placeholder="ABCDEF"
          autoCapitalize="characters"
          spellCheck={false}
          aria-label="Room code"
        />
        <button
          className="nf-btn nf-btn-info"
          disabled={busy || editServer || code.length !== 6}
          onClick={() => {
            saveName();
            wt.join(code, name.trim() || "Guest");
          }}
        >
          Join
        </button>
      </div>
      {s.error && <p className="wt-error">{s.error}</p>}
    </div>
  );
}

function Room({ s }) {
  const [text, setText] = useState("");
  const [copied, setCopied] = useState(false);
  const chatEnd = useRef(null);
  const isHost = s.host === s.you;
  useEffect(() => {
    chatEnd.current?.scrollIntoView({ block: "end" });
  }, [s.chat.length]);

  return (
    <div className="wt-body">
      <div className="wt-code-box">
        <div>
          <div className="wt-label">Room code</div>
          <div className="wt-code">{s.code}</div>
        </div>
        <button
          className="nf-btn nf-btn-info"
          onClick={() => {
            navigator.clipboard?.writeText(s.code).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      {s.status === "connecting" && <p className="wt-note">Reconnecting…</p>}
      <div className="wt-qr-row">
        <JoinQr text={joinLink(s.code)} />
        <p className="wt-note">
          Scan with a phone that has Superstream to join, or enter the code on
          any device.
        </p>
      </div>

      <div className="wt-label">In this room ({s.members.length})</div>
      <ul className="wt-people">
        {s.members.map((m) => (
          <li key={m.id}>
            <span className="wt-avatar">{(m.name || "?")[0].toUpperCase()}</span>
            {m.name}
            {m.id === s.you && <span className="wt-tag">you</span>}
            {m.id === s.host && <span className="wt-tag wt-tag-host">host</span>}
          </li>
        ))}
      </ul>

      {isHost ? (
        <label className="wt-toggle">
          <input type="checkbox" checked={s.shared} onChange={(e) => wt.setShared(e.target.checked)} />
          Let everyone control playback
        </label>
      ) : (
        <p className="wt-note">
          {s.shared ? "Everyone can play, pause and seek." : "The host controls playback."}
        </p>
      )}

      <div className="wt-reactions">
        {REACTIONS.map((e) => (
          <button key={e} onClick={() => wt.react(e)} aria-label={`React ${e}`}>
            {e}
          </button>
        ))}
      </div>

      <div className="wt-chat">
        {s.chat.length === 0 && <p className="wt-note">No messages yet.</p>}
        {s.chat.map((m, i) => (
          <div key={i} className={`wt-msg${m.mine ? " mine" : ""}`}>
            {!m.mine && <b>{m.from}</b>} {m.text}
          </div>
        ))}
        <div ref={chatEnd} />
      </div>
      <form
        className="wt-row"
        onSubmit={(e) => {
          e.preventDefault();
          wt.chat(text);
          setText("");
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Say something…" maxLength={300} enterKeyHint="send" />
        <button className="nf-btn nf-btn-info" disabled={!text.trim()}>
          Send
        </button>
      </form>

      <button className="nf-btn wt-leave wt-wide" onClick={() => wt.leave()}>
        Leave room
      </button>
    </div>
  );
}
