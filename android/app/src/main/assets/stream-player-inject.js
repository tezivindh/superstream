// Injected by StreamPlayerPlugin at document start into EVERY frame of the
// player WebView, cross-origin iframes included. Prefixed at runtime with
// `window.__SB_SITE_CSS = { host: css, ... }`.
//
//  - per-site CSS (Android version of src/ipc/siteTweaks.js)
//  - progress reports to native via the sbBridge web message listener
//    (Android version of src/ipc/player.js queryVideoProgress)
//  - TV remote / keyboard control of the <video>, forwarded to whichever
//    frame actually holds the video
(function () {
  if (window.__sbInjected) return;
  window.__sbInjected = true;

  // ── Site CSS ────────────────────────────────────────────────────────────
  try {
    var host = location.hostname;
    var rules = window.__SB_SITE_CSS || {};
    var css = null;
    for (var h in rules) {
      if (host === h || host.slice(-(h.length + 1)) === "." + h) css = rules[h];
    }
    if (css) {
      var addStyle = function () {
        if (document.getElementById("__sb_site_css")) return;
        var st = document.createElement("style");
        st.id = "__sb_site_css";
        st.textContent = css;
        (document.head || document.documentElement).appendChild(st);
      };
      if (document.readyState === "loading")
        document.addEventListener("DOMContentLoaded", addStyle);
      else addStyle();
    }
  } catch (e) {}

  // ── Video helpers ───────────────────────────────────────────────────────
  function findVideo() {
    var vids = document.querySelectorAll("video");
    var best = null;
    for (var i = 0; i < vids.length; i++) {
      var v = vids[i];
      if (!v.duration || v.duration === Infinity) continue;
      if (!best || (!v.paused && best.paused) || v.duration > best.duration) best = v;
    }
    return best;
  }

  function track(v) {
    if (v.__sbTracked) return;
    v.__sbTracked = true;
    v.addEventListener("seeked", function () {
      v.__sbLastSeek = Date.now();
      v.__sbLastSeekTo = v.currentTime;
    });
    // A pause the user made (site button, our controls, PiP) must stick:
    // auto-start below would otherwise press play again.
    v.addEventListener("pause", function () {
      if (v.currentTime > 0.5 && !v.ended) v.__sbUserPaused = true;
    });
    v.addEventListener("play", function () {
      v.__sbUserPaused = false;
      report();
    });
    v.addEventListener("pause", report);
    v.addEventListener("ended", function () {
      post({ type: "ended" });
    });
  }

  function post(o) {
    if (typeof sbBridge === "undefined") return;
    try {
      sbBridge.postMessage(JSON.stringify(o));
    } catch (e) {}
  }

  // ── Resume where the user left off (once per page) ──────────────────────
  // Only for the main feature, so pre-roll ads (< 2 min) are not seeked.
  function maybeResume(v) {
    var start = +window.__SB_START_AT || 0;
    if (window.__sbResumed || start < 15) return;
    if (v.duration < Math.max(120, start + 60)) return;
    window.__sbResumed = true;
    if (v.currentTime < start - 15) {
      try {
        v.currentTime = start - 3; // a little overlap for context
      } catch (e) {}
    }
  }

  // ── Auto-start ──────────────────────────────────────────────────────────
  // Many embeds show a click-to-play poster (often inside a nested iframe a
  // TV remote cannot reach). Click the big play control near the centre once
  // the page settles; start a main video that loaded paused.
  var pageStart = Date.now();
  function visible(el) {
    var r = el.getBoundingClientRect();
    if (r.width < 30 || r.height < 30) return null;
    var s = getComputedStyle(el);
    if (s.visibility === "hidden" || s.display === "none" || +s.opacity < 0.1) return null;
    return r;
  }
  function findPlayButton() {
    var els = document.querySelectorAll(
      '[id*="play" i],[class*="play" i],[aria-label*="play" i],button,[role="button"]',
    );
    var cx = innerWidth / 2, cy = innerHeight / 2, best = null, bestD = Infinity;
    var screenArea = innerWidth * innerHeight;
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el.closest && el.closest("video")) continue;
      if (/^(IFRAME|VIDEO|BODY|HTML)$/.test(el.tagName)) continue;
      var label = ((el.id || "") + " " + (el.className && el.className.baseVal != null ? el.className.baseVal : el.className || "") + " " + (el.getAttribute("aria-label") || "") + " " + (el.innerText || "")).toLowerCase();
      if (!/play|start|watch|▶/.test(label)) continue;
      // (JW Player's main button is "jw-icon-display", so "display" is fine)
      if (/playlist|player-?list|autoplay|replay|speed|rate/.test(label)) continue;
      var r = visible(el);
      if (!r) continue;
      // Skip wrappers (player containers): a play control is small.
      if (r.width * r.height > screenArea * 0.25) continue;
      var d = Math.hypot(r.left + r.width / 2 - cx, r.top + r.height / 2 - cy);
      // Prefer real buttons over generic elements at the same spot.
      if (el.tagName !== "BUTTON" && el.getAttribute("role") !== "button") d += 40;
      if (d < Math.min(innerWidth, innerHeight) * 0.35 && d < bestD) {
        best = el;
        bestD = d;
      }
    }
    return best;
  }
  function clickPlay() {
    var b = findPlayButton();
    if (!b) return false;
    // Icons (e.g. <svg class="lucide-play">) can't .click(): use their button.
    var target = (b.closest && b.closest('button,[role="button"],a')) || b;
    try {
      if (typeof target.click === "function") target.click();
      else target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    } catch (e) {}
    return true;
  }
  function autoStart() {
    // ExoPlayer plays the stream: never start the embed's copy again
    if (window.__sbNativeOn) return;
    var v = findVideo();
    if (v) {
      if (v.paused && !v.__sbUserPaused && v.duration > 120 && Date.now() - pageStart < 20000) {
        var p = v.play();
        if (p && p.catch) p.catch(function () {});
      }
      return;
    }
    // A video that is already loading a source: its player is starting and a
    // click could toggle it to pause. (An empty <video> waiting behind a
    // click-to-play button has no source yet, so clicking is right there.)
    var vids = document.querySelectorAll("video");
    for (var i = 0; i < vids.length; i++) {
      if (vids[i].currentSrc || vids[i].src || vids[i].networkState === 2) return;
    }
    if (window.__sbAutoClicks >= 2) return;
    if (clickPlay()) window.__sbAutoClicks = (window.__sbAutoClicks || 0) + 1;
  }
  [2500, 6000, 10000].forEach(function (t) {
    setTimeout(autoStart, t);
  });

  // ── Progress → native ───────────────────────────────────────────────────
  function bufferedEnd(v) {
    try {
      var b = v.buffered;
      for (var i = 0; i < b.length; i++) {
        if (b.start(i) <= v.currentTime + 0.5 && b.end(i) >= v.currentTime) return b.end(i);
      }
    } catch (e) {}
    return v.currentTime;
  }

  // The site loads a track's lines only when it is turned on: turn it on
  // (hidden), wait for the cues, hand them to native as WebVTT.
  function vttTime(s) {
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = (s % 60).toFixed(3);
    return (h < 10 ? "0" : "") + h + ":" + (m < 10 ? "0" : "") + m + ":" + (x < 10 ? "0" : "") + x;
  }
  function fetchSub(v, id) {
    if (!window.__sbFetchSubText) return post({ type: "subs", vtt: "" });
    window.__sbFetchSubText(v, id, function (vtt, label, lang) {
      post({ type: "subs", label: label || "Subtitles", lang: lang || "", vtt: vtt || "" });
    });
  }
  var reportN = 0;

  function report() {
    var v = findVideo();
    if (!v) return;
    var tracks = null;
    if (reportN++ % 4 === 0) {
      try {
        tracks = window.__sbTrackInfo ? window.__sbTrackInfo(v) : null;
      } catch (e) {}
    }
    track(v);
    maybeResume(v);
    post({
      type: "progress",
      currentTime: v.currentTime,
      duration: v.duration,
      paused: v.paused,
      buffered: bufferedEnd(v),
      // a plain file (mp4/webm) can be played natively too; blob: (MSE) can't
      src: /^https?:/.test(v.currentSrc || "") ? v.currentSrc : "",
      page: location.href,
      tracks: tracks,
      vw: v.videoWidth || 0,
      vh: v.videoHeight || 0,
      rate: v.playbackRate || 1,
      recentUserSeek: v.__sbLastSeek ? Date.now() - v.__sbLastSeek < 6000 : false,
      lastUserSeekTo: v.__sbLastSeekTo == null ? null : v.__sbLastSeekTo,
    });
  }
  // Twice a second keeps the native seek bar smooth.
  setInterval(report, 500);

  // ── Silence (native player owns playback) ───────────────────────────────
  // Every video in every frame stays paused + muted, ads and previews too
  // (they have no finite duration, so progress never reports them).
  function silenceNow() {
    if (!window.__sbNativeOn) return;
    var vids = document.getElementsByTagName("video");
    for (var i = 0; i < vids.length; i++) {
      try {
        vids[i].muted = true;
        if (!vids[i].paused) vids[i].pause();
      } catch (e) {}
    }
  }
  window.__sbSilence = function (on) {
    window.__sbNativeOn = !!on;
    silenceNow();
    for (var i = 0; i < window.frames.length; i++) {
      try {
        window.frames[i].postMessage({ __sbSilence: !!on }, "*");
      } catch (e) {}
    }
  };
  setInterval(silenceNow, 500);
  document.addEventListener("play", silenceNow, true);

  // ── Commands from native controls ───────────────────────────────────────
  // Arrive on this frame's sbBridge (native keeps the reply channel of the
  // frame that reported the video). __sbCommand is the old-WebView fallback:
  // the top frame tries itself, then relays to child frames.
  function runCommand(c) {
    var v = findVideo();
    if (!v) return false;
    try {
      switch (c.cmd) {
        case "seek":
          v.currentTime = Math.max(0, Math.min(v.duration - 0.5, +c.t || 0));
          break;
        case "seekBy":
          v.currentTime = Math.max(0, Math.min(v.duration - 0.5, v.currentTime + (+c.d || 0)));
          break;
        case "play":
          var p = v.play();
          if (p && p.catch) p.catch(function () {});
          break;
        case "pause":
          v.pause();
          break;
        case "toggle":
          if (v.paused) v.play();
          else v.pause();
          break;
        case "rate":
          v.playbackRate = +c.r || 1;
          break;
        case "altClick": // press the site's own audio-language button
          if (window.__sbClickAudio) window.__sbClickAudio(c.dom);
          break;
        case "fill": // fill the screen (crop) vs fit (letterbox), see embed-takeover.js
          if (c.on) document.documentElement.setAttribute("data-sb-fill", "");
          else document.documentElement.removeAttribute("data-sb-fill");
          break;
        case "fetchSub":
          fetchSub(v, String(c.id || ""));
          break;
        case "captions": window.__sbCaptions(v,c.vtt,c.label,c.lang); break;
        case "track":
          if (window.__sbSelectTrack) window.__sbSelectTrack(v, c.kind, c.id);
          reportN = 0; // send the new selection with the next report
          break;
        case "mute": // native player took over; keep this copy silent
          v.muted = true;
          break;
        case "unmute": // back on the embed: stop silencing this frame
          window.__sbNativeOn = false;
          v.muted = false;
          break;
        default:
          return false;
      }
    } catch (e) {}
    setTimeout(report, 50);
    return true;
  }

  function relayCommand(c) {
    for (var i = 0; i < window.frames.length; i++) {
      try {
        window.frames[i].postMessage({ __sbCmd: c }, "*");
      } catch (e) {}
    }
  }

  window.__sbCommand = function (json) {
    var c;
    try {
      c = typeof json === "string" ? JSON.parse(json) : json;
    } catch (e) {
      return;
    }
    if (!runCommand(c)) relayCommand(c);
  };

  if (typeof sbBridge !== "undefined") {
    sbBridge.onmessage = function (e) {
      window.__sbCommand(e.data);
    };
  }

  // ── Remote control ──────────────────────────────────────────────────────
  // Keys arrive in the focused frame (usually the top page). If this frame
  // has no video, pass the key down to all child frames.
  var HANDLED = {
    ArrowLeft: 1,
    ArrowRight: 1,
    ArrowUp: 1,
    ArrowDown: 1,
    Enter: 1,
    " ": 1,
    MediaPlayPause: 1,
    MediaPlay: 1,
    MediaPause: 1,
    MediaFastForward: 1,
    MediaRewind: 1,
  };

  function interactiveFocus() {
    var a = document.activeElement;
    if (!a || a === document.body || a.tagName === "VIDEO") return false;
    return /^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(a.tagName) || a.isContentEditable;
  }

  function apply(key) {
    var v = findVideo();
    if (!v) return false;
    switch (key) {
      case "ArrowLeft":
      case "MediaRewind":
        v.currentTime = Math.max(0, v.currentTime - 10);
        break;
      case "ArrowRight":
      case "MediaFastForward":
        v.currentTime = Math.min(v.duration - 1, v.currentTime + 10);
        break;
      case "ArrowUp":
        v.muted = false;
        v.volume = Math.min(1, v.volume + 0.1);
        break;
      case "ArrowDown":
        v.volume = Math.max(0, v.volume - 0.1);
        break;
      case "MediaPlay":
        v.play();
        break;
      case "MediaPause":
        v.pause();
        break;
      default:
        if (v.paused) v.play();
        else v.pause();
    }
    return true;
  }

  function forward(key) {
    for (var i = 0; i < window.frames.length; i++) {
      try {
        window.frames[i].postMessage({ __sbKey: key }, "*");
      } catch (e) {}
    }
  }

  document.addEventListener(
    "keydown",
    function (e) {
      if (!HANDLED[e.key]) return;
      // Let focused site controls (buttons, menus) handle Enter themselves.
      if ((e.key === "Enter" || e.key === " ") && interactiveFocus()) return;
      if (apply(e.key)) {
        e.preventDefault();
        e.stopPropagation();
      } else if (window.frames.length) {
        forward(e.key);
        // site's player mode: arrows must still move focus on the page
        if (!window.__sbTakeoverOff) e.preventDefault();
      }
    },
    true,
  );

  window.addEventListener("message", function (e) {
    if (e.data && typeof e.data.__sbSilence === "boolean") {
      window.__sbSilence(e.data.__sbSilence);
      return;
    }
    var c = e.data && e.data.__sbCmd;
    if (c) {
      if (!runCommand(c)) relayCommand(c);
      return;
    }
    var key = e.data && e.data.__sbKey;
    if (!key || !HANDLED[key]) return;
    if (!apply(key)) forward(key);
  });
})();
