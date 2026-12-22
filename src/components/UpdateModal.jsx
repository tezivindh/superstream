import { useEffect, useRef } from "react";
import { useUpdate, updateAction } from "../utils/updates";
import { isTV } from "../platform";
import "./updates.css";

const labels = {
  idle: "Automatic updates enabled",
  checking: "Checking for updates…",
  latest: "You are using the latest version",
  available: "New update available",
  downloading: "Downloading update",
  verifying: "Verifying update…",
  ready: "Update ready to install",
  permission: "Allow Superstream to install apps in Android settings",
  installing: "Installing update…",
  restarting: "Restarting Superstream…",
  error: "Update failed",
};
const size = n => (n / 1048576).toFixed(2) + " MB";

export function UpdatePanel({ onClose, activeDownloads }) {
  const u = useUpdate();
  const downloading = u.phase === "downloading";
  const percent = downloading && u.size ? Math.floor(u.bytes * 100 / u.size) : 0;
  const busy = ["checking","verifying","installing","permission","restarting"].includes(u.phase);
  return <section className="update-panel">
    <h3>Superstream {u.current}</h3>
    {u.latest && <p>Latest release · {u.latest} {u.size > 0 && " · " + size(u.size)}</p>}
    <strong role="status">{labels[u.phase]} {downloading && percent + "%"}</strong>
    {downloading && <>
      <progress value={percent} max="100" />
      <small>{size(u.bytes || 0)} of {size(u.size)} · {size(u.speed || 0)}/s</small>
    </>}
    {(u.error || u.warning) && <p role="alert">{u.error || u.warning}</p>}
    {u.notes && <details><summary tabIndex={0}>Release notes</summary><div tabIndex={0}>{u.notes}</div></details>}
    {activeDownloads > 0 && <p>Restarting will interrupt {activeDownloads} active downloads.</p>}
    <footer>
      {u.phase === "ready" && <button className="btn" data-install-update onClick={() => updateAction("install")}>Update Now</button>}
      <button className="btn btn-ghost" disabled={busy || downloading} onClick={() => updateAction("check")}>
        {u.phase === "error" ? "Retry" : "Check for Updates"}
      </button>
      {onClose && <button className="btn btn-ghost" onClick={onClose}>Remind Me Later</button>}
    </footer>
  </section>;
}

export default function UpdateModal(props) {
  const dialog = useRef(null);
  const { phase } = useUpdate();
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    if (!isTV()) return;
    const root = dialog.current;
    const target = root.querySelector("[data-install-update]") || root.querySelector("button:enabled");
    target?.focus();
  }, [phase]);
  function navigate(e) {
    if (isTV() && (e.key === "Enter" || e.keyCode === 23 || e.key === "Select")) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) e.target.closest("button:enabled,summary")?.click();
      return;
    }
    if (!e.key.startsWith("Arrow")) return;
    const notes = e.target.closest("details div");
    if (notes && ((e.key === "ArrowUp" && notes.scrollTop > 0) ||
      (e.key === "ArrowDown" && notes.scrollTop + notes.clientHeight < notes.scrollHeight - 1))) return;
    const items = [...dialog.current.querySelectorAll("button:enabled,summary,details[open] div")];
    const direction = ["ArrowUp","ArrowLeft"].includes(e.key) ? -1 : 1;
    e.preventDefault();
    e.stopPropagation();
    items[(items.indexOf(e.target) + direction + items.length) % items.length]?.focus();
  }
  return <dialog ref={dialog} className="update-dialog" aria-label="Superstream updates"
    onCancel={props.onClose} onKeyDown={navigate}><UpdatePanel {...props} /></dialog>;
}
