// Android detail pages: pick the streaming source before pressing Play
// (the desktop picks it inside the inline player, which Android doesn't show).
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { serverBadges } from "../utils/serverScore";
import { setGamepadFocus } from "../utils/gamepadSpatialNav";
import { isTV } from "../platform";
import { useTranslation } from "react-i18next";

export default function AndroidSourcePicker({ sources, value, onPick }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const activeRef = useRef(null);
  const triggerRef = useRef(null);
  const current = sources.find((s) => s.id === value);

  useEffect(() => {
    if (open && isTV() && activeRef.current) setGamepadFocus(activeRef.current);
  }, [open]);

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus && isTV() && triggerRef.current)
      setTimeout(() => setGamepadFocus(triggerRef.current), 0);
  };

  return (
    <>
      <button
        ref={triggerRef}
        className="btn btn-secondary nf-server-btn"
        onClick={() => setOpen(true)}
        aria-label={`${t("nf.server", "Server")}: ${current?.label ?? t("nf.choose", "Choose")}`}
      >
        <span className="nf-server-label">{t("nf.server", "Server")}</span>
        <span className="nf-server-name">{current?.label ?? t("nf.choose", "Choose")}</span>
        <span aria-hidden="true">▾</span>
      </button>
      {open &&
        createPortal(
          <div className="modal-overlay source-sheet" onClick={() => close()}>
            <div
              className="source-sheet__panel"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="source-sheet__title">{t("nf.server", "Server")}</div>
              {(() => {
                const badges = serverBadges(sources.map((x) => x.id));
                return sources.map((src) => (
                <button
                  key={src.id}
                  ref={src.id === value ? activeRef : undefined}
                  className={
                    "source-sheet__item" +
                    (src.id === value ? " source-sheet__item--active" : "")
                  }
                  onClick={() => {
                    close();
                    if (src.id !== value) onPick(src.id);
                  }}
                >
                  <span>{src.label}</span>
                  {src.tag && (
                    <span className="source-dropdown__tag">{src.tag}</span>
                  )}
                  {src.note && (
                    <span className="source-dropdown__note">{src.note}</span>
                  )}
                  {badges[src.id] && <span className="source-badge">{badges[src.id]}</span>}
                </button>
                ));
              })()}
              <button
                className="btn btn-ghost source-sheet__close"
                data-gamepad-close
                onClick={() => close()}
              >
                {t("nf.close", "Close")}
              </button>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
