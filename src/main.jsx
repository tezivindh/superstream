// The Android bridge must be installed before any module that reads
// window.electron at load time (storage.js etc.), so the app is loaded
// with dynamic imports after it.
// Older Android WebViews lack AbortSignal.timeout (used by update/Invidious checks).
if (typeof AbortSignal !== "undefined" && !AbortSignal.timeout) {
  AbortSignal.timeout = (ms) => {
    const c = new AbortController();
    setTimeout(() => c.abort(new DOMException("The operation timed out.", "TimeoutError")), ms);
    return c.signal;
  };
}

// Carry data saved under the old key prefix over first.
await import("./utils/migrateStorage");
await import("./platform/androidShim");
await import("./i18n");
await import("./styles/global.css");
await import("./styles/netflix.css");

const React = (await import("react")).default;
const ReactDOM = (await import("react-dom/client")).default;
const { default: App } = await import("./App");

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
