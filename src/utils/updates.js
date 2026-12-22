import { useEffect, useSyncExternalStore } from "react";

let state = { phase: "idle" };
let sequence = 0;
const listeners = new Set();
function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const snapshot = () => state;

export async function updateAction(action) {
  if (!window.electron?.updater) return;
  const id = ++sequence;
  let next;
  try {
    next = await window.electron.updater(action);
  } catch (e) {
    next = { ...state, phase: "error", error: e.message };
  }
  if (id !== sequence || JSON.stringify(state) === JSON.stringify(next)) return;
  state = next;
  listeners.forEach(listener => listener());
}

export function useUpdate(start = false) {
  useEffect(() => {
    if (!start || !window.electron?.updater) return;
    updateAction("mounted");
    const online = () => updateAction("check");
    const refresh = () => updateAction("status");
    const timer = setInterval(refresh, 1000);
    window.addEventListener("online", online);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", online);
      window.removeEventListener("focus", refresh);
    };
  }, [start]);
  return useSyncExternalStore(subscribe, snapshot);
}
