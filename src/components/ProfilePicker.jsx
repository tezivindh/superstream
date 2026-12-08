// "Who's watching?" – full-screen profile picker + manage profiles.
import { useEffect, useRef, useState } from "react";
import {
  getProfiles,
  getActiveProfileId,
  switchProfile,
  createProfile,
  updateProfile,
  deleteProfile,
  setPin,
  checkPin,
  PROFILE_COLORS,
} from "../utils/profiles";

export function ProfileAvatar({ profile, size = 40 }) {
  if (!profile) return null;
  return (
    <span
      className="pf-avatar"
      style={{ width: size, height: size, background: profile.color, fontSize: size * 0.45 }}
      aria-hidden="true"
    >
      {(profile.name || "?")[0].toUpperCase()}
      {profile.kids && <span className="pf-kids-dot">K</span>}
    </span>
  );
}

export default function ProfilePicker({ onDone, startManaging = false }) {
  const [list, setList] = useState(getProfiles);
  const [manage, setManage] = useState(startManaging);
  const [editing, setEditing] = useState(null); // profile | "new"
  const [pinFor, setPinFor] = useState(null);
  const refresh = () => setList(getProfiles());
  const firstBtn = useRef(null);
  useEffect(() => {
    firstBtn.current?.focus({ preventScroll: true });
  }, [manage, editing]);

  const pick = (p) => {
    if (manage) return setEditing(p);
    if (p.pin) return setPinFor(p);
    if (!switchProfile(p.id)) onDone?.();
  };

  if (editing)
    return (
      <ProfileEditor
        profile={editing === "new" ? null : editing}
        canDelete={list.length > 1 && editing !== "new"}
        onClose={() => {
          setEditing(null);
          refresh();
        }}
      />
    );

  return (
    <div className="pf-screen" role="dialog" aria-label="Who's watching?">
      <h1 className="pf-title">{manage ? "Manage profiles" : "Who's watching?"}</h1>
      <div className="pf-grid">
        {list.map((p, i) => (
          <button
            key={p.id}
            ref={i === 0 ? firstBtn : undefined}
            className={`pf-tile${p.id === getActiveProfileId() ? " is-current" : ""}`}
            onClick={() => pick(p)}
          >
            <span className="pf-tile-art">
              <ProfileAvatar profile={p} size={112} />
              {manage && <span className="pf-edit-badge">✎</span>}
              {!manage && p.pin && <span className="pf-lock" aria-label="PIN protected">🔒</span>}
            </span>
            <span className="pf-name">{p.name}</span>
          </button>
        ))}
        {list.length < 6 && (
          <button className="pf-tile" onClick={() => setEditing("new")}>
            <span className="pf-tile-art pf-add">+</span>
            <span className="pf-name">Add profile</span>
          </button>
        )}
      </div>
      <button className="pf-manage" onClick={() => setManage(!manage)}>
        {manage ? "Done" : "Manage profiles"}
      </button>
      {pinFor && (
        <PinPad
          title={`Enter PIN for ${pinFor.name}`}
          onCancel={() => setPinFor(null)}
          onEnter={async (pin) => {
            if (await checkPin(pinFor, pin)) {
              if (!switchProfile(pinFor.id)) onDone?.();
              return true;
            }
            return false;
          }}
        />
      )}
    </div>
  );
}

function ProfileEditor({ profile, canDelete, onClose }) {
  const [name, setName] = useState(profile?.name || "");
  const [color, setColor] = useState(profile?.color || PROFILE_COLORS[getProfiles().length % PROFILE_COLORS.length]);
  const [kids, setKids] = useState(!!profile?.kids);
  const [pinMode, setPinMode] = useState(false);
  const save = () => {
    if (!name.trim()) return;
    if (profile) updateProfile(profile.id, { name: name.trim().slice(0, 20), color, kids });
    else createProfile({ name, color, kids });
    onClose();
  };
  return (
    <div className="pf-screen" role="dialog" aria-label={profile ? "Edit profile" : "Add profile"}>
      <h1 className="pf-title">{profile ? "Edit profile" : "Add profile"}</h1>
      <div className="pf-editor">
        <ProfileAvatar profile={{ name: name || "?", color, kids }} size={120} />
        <div className="pf-fields">
          <input
            className="pf-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name"
            maxLength={20}
            autoFocus
          />
          <div className="pf-colors" role="radiogroup" aria-label="Colour">
            {PROFILE_COLORS.map((c) => (
              <button
                key={c}
                role="radio"
                aria-checked={c === color}
                aria-label={`Colour ${c}`}
                className={`pf-color${c === color ? " is-on" : ""}`}
                style={{ background: c }}
                onClick={() => setColor(c)}
              />
            ))}
          </div>
          <label className="pf-check">
            <input type="checkbox" checked={kids} onChange={(e) => setKids(e.target.checked)} />
            Kids profile <span>Only titles rated 12 and under</span>
          </label>
          {profile && (
            <button className="pf-link" onClick={() => setPinMode(true)}>
              {profile.pin ? "Change or remove PIN" : "Add a PIN"}
            </button>
          )}
        </div>
      </div>
      <div className="pf-actions">
        <button className="nf-btn nf-btn-play" onClick={save} disabled={!name.trim()}>
          Save
        </button>
        <button className="nf-btn nf-btn-info" onClick={onClose} data-gamepad-close="">
          Cancel
        </button>
        {canDelete && (
          <button
            className="nf-btn pf-delete"
            onClick={() => {
              deleteProfile(profile.id);
              onClose();
            }}
          >
            Delete profile
          </button>
        )}
      </div>
      {pinMode && (
        <PinPad
          title={profile.pin ? "New PIN (or leave empty to remove)" : "Choose a 4-digit PIN"}
          allowEmpty={!!profile.pin}
          onCancel={() => setPinMode(false)}
          onEnter={async (pin) => {
            await setPin(profile.id, pin || null);
            setPinMode(false);
            return true;
          }}
        />
      )}
    </div>
  );
}

function PinPad({ title, onEnter, onCancel, allowEmpty }) {
  const [pin, setPinVal] = useState("");
  const [error, setError] = useState(false);
  const submit = async (value) => {
    if (await onEnter(value)) return;
    setError(true);
    setPinVal("");
  };
  const press = (d) => {
    setError(false);
    const next = (pin + d).slice(0, 4);
    setPinVal(next);
    if (next.length === 4) submit(next);
  };
  useEffect(() => {
    const onKey = (e) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === "Backspace") setPinVal((p) => p.slice(0, -1));
      else if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  return (
    <div className="nf-sheet-overlay pf-pin-overlay" onClick={onCancel} data-gamepad-close="">
      <div className="nf-sheet pf-pin" onClick={(e) => e.stopPropagation()}>
        <div className="pf-pin-title">{title}</div>
        <div className={`pf-dots${error ? " is-error" : ""}`} aria-live="polite">
          {[0, 1, 2, 3].map((i) => (
            <span key={i} className={i < pin.length ? "on" : ""} />
          ))}
        </div>
        {error && <div className="pf-pin-error">Wrong PIN</div>}
        <div className="pf-keys">
          {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
            <button key={d} onClick={() => press(d)}>
              {d}
            </button>
          ))}
          <button onClick={() => (allowEmpty ? submit("") : onCancel())}>{allowEmpty ? "Clear" : "Cancel"}</button>
          <button onClick={() => press("0")}>0</button>
          <button onClick={() => setPinVal((p) => p.slice(0, -1))} aria-label="Delete">
            ⌫
          </button>
        </div>
      </div>
    </div>
  );
}
