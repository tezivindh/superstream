import { registerPlugin } from "@capacitor/core";
import { useEffect, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import { isAndroid, isTV } from "../platform";

const pairing = registerPlugin("DevicePairing");
const labels = {
  starting: "Preparing a private connection…",
  waiting: "Waiting for your phone",
  connecting: "Connecting…",
  validating: "Checking your token with TMDB…",
  success: "✓ Connected to TMDB",
  failed: "Connection interrupted. Check the network and try again.",
  unreachable: "Phone connected. The TV could not verify the token with TMDB. Check the TV’s internet connection and retry.",
  storage: "TMDB accepted the token, but the TV could not save it. Check TV storage and retry.",
  expired: "Code expired. Generate another code.",
  invalid: "TMDB rejected the token. Your previous token is unchanged.",
};

export default function PairDevice({ configured = false, onSkip }) {
  const tv = isTV();
  const [state, set] = useState(null);
  const dialog = useRef();
  const attempt = useRef(0);
  const close = () => {
    attempt.current++;
    pairing.stop();
    set(null);
    onSkip?.();
  };
  useEffect(() => {
    if (tv && onSkip) start();
    return () => {
      if (attempt.current) {
        attempt.current++;
        pairing.stop();
      }
    };
  }, [tv, !!onSkip]);
  useEffect(() => {
    if (!state) return;
    if (!dialog.current.open) dialog.current.showModal();
    dialog.current.querySelector("button")?.focus();
    if (tv && state.phase === "success") {
      dialog.current.animate?.([{opacity:0.4},{opacity:1}],300);
      const timer = setTimeout(() => location.reload(), 1300);
      return () => clearTimeout(timer);
    }
    if (!tv || !["waiting","connecting","validating"].includes(state.phase)) return;
    const id = attempt.current;
    const interval = setInterval(async () => {
      const next = await pairing.status();
      if (attempt.current === id) set(old => ({ ...old, ...next }));
    }, 500);
    return () => clearInterval(interval);
  }, [state?.phase, tv]);

  if (!isAndroid || (!tv && !configured)) return null;
  async function start() {
    const id = ++attempt.current;
    set({phase:"starting"});
    try {
      if (!tv) {
        const device = await pairing.scan();
        if (attempt.current === id) set({ ...device, phase:"confirm" });
        return;
      }
      const { qr, name } = await pairing.receive();
      if (attempt.current !== id) return;
      const code = qrcode(0,"M");
      // The QR byte encoder expects ASCII. Preserve Unicode TV model names.
      code.addData(qr.replace(/[^\x00-\x7f]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4,"0")));
      code.make();
      set({name, phase:"waiting", left:120, image:code.createDataURL(6,24)});
    } catch(e) {
      if (attempt.current === id) set({phase:"error",error:e.message});
    }
  }
  async function send() {
    const id = ++attempt.current;
    set({phase:"connecting"});
    try {
      await pairing.send();
      if (attempt.current === id) set({phase:"success"});
    } catch(e) {
      if (attempt.current === id) set({phase:"error",error:e.message});
    }
  }
  return <>
    {!onSkip && <button className="btn" data-pair onClick={start}>
      {tv ? "Get Access Token from Mobile" : "Share Access Token"}
    </button>}
    {state && <dialog ref={dialog} className={tv && state.phase === "waiting" ? "update-dialog tv-pair" : "update-dialog"} onCancel={close}
      aria-label="Connect Superstream" onKeyDown={e => {
        if (!e.key.startsWith("Arrow")) return;
        e.preventDefault();
        const buttons = [...dialog.current.querySelectorAll("button")];
        buttons.find(b => b !== document.activeElement)?.focus();
      }}>
      <section className="update-panel" style={{textAlign:"center",justifyItems:"center",gap:10}}>
        {state.phase === "waiting" && <>
          <h3>{onSkip ? "Log in with QR code" : state.name}</h3>
          <img src={state.image} alt="Temporary Superstream pairing QR code" />
          <p>On the same network, open Superstream on your Android phone.<br/>Settings → TMDB → Share Access Token<br/>Scan this code and confirm sharing with {state.name}.</p>
          <small>Expires in {state.left}s</small>
        </>}
        {state.phase === "confirm" && <p>Share your TMDB token with <strong>{state.name}</strong> ({state.ip})? Only continue if you scanned your own TV.</p>}
        <strong role="status">{state.error || labels[state.phase]}</strong>
        <footer>
          {state.phase === "confirm" && <button className="btn" onClick={send}>Confirm sharing</button>}
          {["error","invalid","expired","failed","waiting","unreachable","storage"].includes(state.phase) &&
            <button className="btn" onClick={start}>{tv ? "Regenerate QR Code" : "Retry scan"}</button>}
          {state.phase !== "connecting" && state.phase !== "validating" && <button className="btn btn-ghost" onClick={state.phase === "success" && tv ? () => location.reload() : close}>{state.phase === "success" ? "Done" : onSkip ? "Skip for now" : "Cancel"}</button>}
        </footer>
      </section>
    </dialog>}
  </>;
}
