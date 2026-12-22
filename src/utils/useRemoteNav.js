import { useEffect, useRef } from "react";
import {
  moveGamepadFocus,
  confirmGamepadFocus,
  dismissActiveOverlay,
  ensureInitialFocus,
  getGamepadFocus,
} from "./gamepadSpatialNav";
import { isAndroid } from "../platform";

const ARROWS = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

const isTextField = (el) =>
  !!el &&
  (el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT" ||
    el.isContentEditable ||
    (el.tagName === "INPUT" &&
      !/^(button|checkbox|radio|range|submit|reset|color|file)$/i.test(
        el.type,
      )));

/**
 * Android TV remote / keyboard → the same spatial navigation the gamepad
 * uses (gamepadSpatialNav.js), plus the Android Back button.
 *
 *  D-pad          → move focus
 *  Center / Enter → activate the focused element
 *  Back           → close overlay → close search → previous page → exit
 *
 * While the native player is open it owns all key input, so nothing here
 * fires during playback.
 */
export function useRemoteNav({ onBack, canGoBack, closeTransient }) {
  const cbs = useRef({ onBack, canGoBack, closeTransient });
  cbs.current = { onBack, canGoBack, closeTransient };

  useEffect(() => {
    if (!isAndroid) return;

    const onKeyDown = (e) => {
      if (document.querySelector("dialog.update-dialog[open]")) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const dir = ARROWS[e.key];
      const target = document.activeElement;

      if (dir) {
        // Inside a text field, left/right move the caret; up/down leave it.
        // At either end of the text, keep going to the next control (e.g. a
        // Save button beside the field), or the remote could never reach it.
        if (isTextField(target) && (dir === "left" || dir === "right")) {
          const s = target.selectionStart, en = target.selectionEnd;
          const len = (target.value || "").length;
          // No caret (number fields, selects): the arrow can't do anything there.
          const atEdge = s == null || (s === en && (dir === "right" ? en === len : s === 0));
          if (!atEdge) return;
        }
        e.preventDefault();
        ensureInitialFocus();
        moveGamepadFocus(dir);
        return;
      }

      if (e.key === "Enter" && !isTextField(target)) {
        if (!getGamepadFocus()) return;
        e.preventDefault();
        confirmGamepadFocus();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);

    let sub = null;
    let cancelled = false;
    import("@capacitor/app").then(({ App }) => {
      if (cancelled) return;
      sub = App.addListener("backButton", () => {
        const dialog = document.querySelector("dialog.update-dialog[open]");
        if (dialog) { dialog.dispatchEvent(new Event("cancel")); return; }
        const active = document.activeElement;
        if (isTextField(active)) {
          active.blur();
          // Phones: Android already closed the keyboard on the previous
          // press, so this press should close search too. TV: blur only.
          if (document.documentElement.classList.contains("tv")) return;
        }
        if (dismissActiveOverlay()) return;
        if (cbs.current.closeTransient?.()) return;
        if (cbs.current.canGoBack()) cbs.current.onBack();
        else App.minimizeApp();
      });
    });

    return () => {
      cancelled = true;
      window.removeEventListener("keydown", onKeyDown, true);
      Promise.resolve(sub).then((s) => s?.remove());
    };
  }, []);
}
