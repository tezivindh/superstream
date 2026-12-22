// ── Embed control (Windows player) ───────────────────────────────────────────
// The player <webview> loads a third-party embed page whose <video> usually
// lives in a nested cross-origin iframe. From the main process we can reach
// every frame (webFrameMain), so this module:
//  - injects src/shared/embed/embed-takeover.js into every frame (the site's
//    UI is hidden, only the bare video stays: Superstream draws the controls)
//  - reports the main video's state to the renderer (embed-state)
//  - runs control commands in the frame that holds the video (embed-command)
//  - can turn the takeover off ("Use the site's player")
// Android does the same through StreamPlayerPlugin + stream-player-inject.js.

const { ipcMain, webContents } = require("electron");
const fs = require("fs");
const path = require("path");
const { isTakeoverExcluded } = require("./siteTweaks");

let TAKEOVER = "";
try {
  TAKEOVER = fs.readFileSync(
    path.join(__dirname, "..", "shared", "embed", "embed-takeover.js"),
    "utf8",
  );
} catch (e) {
  console.warn("[embedControl] takeover script missing", e.message);
}

// Shared by the state / command snippets: the main <video> of a frame.
const FIND_VIDEO = `
  var vs = document.getElementsByTagName('video'), b = null;
  for (var i = 0; i < vs.length; i++) {
    var v = vs[i], d = v.duration;
    if (!(d > 0)) continue;
    if (!b || (!v.paused && b.paused) || (d > b.duration && v.paused === b.paused)) b = v;
  }
`;

// Click-to-play helper (desktop has no document-start script, so it is
// installed together with the takeover). Same idea as the Android
// stream-player-inject.js auto-start: press the site's big play button once
// the page settles, or start a main video that loaded paused.
const AUTOSTART = `
window.__sbAutoStart = function () {
  ${FIND_VIDEO}
  if (b) {
    if (b.paused && !b.__sbUserPaused && b.duration > 120) {
      try { var p = b.play(); if (p && p.catch) p.catch(function(){}); } catch (e) {}
    }
    return;
  }
  for (var k = 0; k < vs.length; k++) {
    if (vs[k].currentSrc || vs[k].src || vs[k].networkState === 2) return;
  }
  if ((window.__sbAutoClicks || 0) >= 2) return;
  var els = document.querySelectorAll('[id*="play" i],[class*="play" i],[aria-label*="play" i],button,[role="button"]');
  var cx = innerWidth / 2, cy = innerHeight / 2, best = null, bestD = Infinity, area = innerWidth * innerHeight;
  for (var j = 0; j < els.length; j++) {
    var el = els[j];
    if (el.closest && el.closest('video')) continue;
    if (/^(IFRAME|VIDEO|BODY|HTML)$/.test(el.tagName)) continue;
    var cls = el.className && el.className.baseVal != null ? el.className.baseVal : (el.className || '');
    var label = ((el.id || '') + ' ' + cls + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.innerText || '')).toLowerCase();
    if (!/play|start|watch|▶/.test(label)) continue;
    if (/playlist|player-?list|autoplay|replay|speed|rate/.test(label)) continue;
    var r = el.getBoundingClientRect();
    if (r.width < 30 || r.height < 30 || r.width * r.height > area * 0.25) continue;
    var dd = Math.hypot(r.left + r.width / 2 - cx, r.top + r.height / 2 - cy);
    if (el.tagName !== 'BUTTON' && el.getAttribute('role') !== 'button') dd += 40;
    if (dd < Math.min(innerWidth, innerHeight) * 0.35 && dd < bestD) { best = el; bestD = dd; }
  }
  if (!best) return;
  var target = (best.closest && best.closest('button,[role="button"],a')) || best;
  window.__sbAutoClicks = (window.__sbAutoClicks || 0) + 1;
  try {
    if (typeof target.click === 'function') target.click();
    else target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  } catch (e) {}
};
`;

const installJs = (off) =>
  `(function(){if(window.__sbTakeover)return;window.__sbTakeoverOff=${off ? "true" : "false"};\n${TAKEOVER}\n${AUTOSTART}\n})();`;

// Video state for the controls (null = no video in this frame).
const STATE_JS = (off, autostart) => `(function(){
  try {
    if (window.__sbTakeover && (!!window.__sbTakeoverOff) !== ${off ? "true" : "false"} && window.__sbSetTakeover)
      window.__sbSetTakeover(${off ? "false" : "true"});
    ${autostart ? "if (window.__sbAutoStart) window.__sbAutoStart();" : ""}
  } catch (e) {}
  ${FIND_VIDEO}
  if (!b) return null;
  var tracks = [];
  try {
    for (var t = 0; t < b.textTracks.length; t++) {
      var tr = b.textTracks[t];
      if (tr.kind === 'subtitles' || tr.kind === 'captions')
        tracks.push({ i: t, label: tr.label || tr.language || ('Track ' + (t + 1)), on: tr.mode === 'showing' });
    }
  } catch (e) {}
  var buf = b.currentTime;
  try {
    for (var k = 0; k < b.buffered.length; k++)
      if (b.buffered.start(k) <= b.currentTime + 0.5 && b.buffered.end(k) >= b.currentTime) buf = b.buffered.end(k);
  } catch (e) {}
  return {
    ct: b.currentTime, dur: b.duration === Infinity ? 0 : b.duration, live: b.duration === Infinity,
    paused: b.paused, ended: b.ended, muted: b.muted, vol: b.volume, rate: b.playbackRate,
    buf: buf, waiting: !b.paused && b.readyState < 3, tracks: tracks,
    av: (function(){ try { return window.__sbTrackInfo ? window.__sbTrackInfo(b) : null; } catch (e) { return null; } })(),
    vw: b.videoWidth || 0, vh: b.videoHeight || 0, takeover: !!window.__sbTakeoverActive
  };
})()`;

const COMMAND_JS = (c) => `(function(c){
  ${FIND_VIDEO}
  if (!b) return false;
  try {
    switch (c.cmd) {
      case 'seek': b.currentTime = Math.max(0, Math.min(b.duration - 0.5, +c.t || 0)); break;
      case 'seekBy': b.currentTime = Math.max(0, Math.min(b.duration - 0.5, b.currentTime + (+c.d || 0))); break;
      case 'play': b.__sbUserPaused = false; var p = b.play(); if (p && p.catch) p.catch(function(){}); break;
      case 'pause': b.__sbUserPaused = true; b.pause(); break;
      case 'toggle':
        if (b.paused) { b.__sbUserPaused = false; var q = b.play(); if (q && q.catch) q.catch(function(){}); }
        else { b.__sbUserPaused = true; b.pause(); }
        break;
      case 'volume': b.volume = Math.max(0, Math.min(1, +c.v)); if (b.volume > 0) b.muted = false; break;
      case 'mute': b.muted = !!c.on; break;
      case 'rate': b.playbackRate = +c.r || 1; break;
      case 'captions': window.__sbCaptions(b,c.vtt,c.label,c.lang); break;
      case 'track':
        if (c.kind && window.__sbSelectTrack) { window.__sbSelectTrack(b, c.kind, c.id); break; }
        for (var t = 0; t < b.textTracks.length; t++)
          b.textTracks[t].mode = t === +c.i ? 'showing' : (b.textTracks[t].mode === 'showing' ? 'disabled' : b.textTracks[t].mode);
        break;
      default: return false;
    }
  } catch (e) {}
  return true;
})(${JSON.stringify(c)})`;

const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
};

const offFor = new Map(); // webContents id -> takeover off ("site's player")

function allFrames(wc) {
  try {
    return wc.mainFrame ? wc.mainFrame.framesInSubtree : [];
  } catch {
    return [];
  }
}

function excluded(wc, frame) {
  return isTakeoverExcluded(hostOf(wc.getURL())) || isTakeoverExcluded(hostOf(frame.url));
}

function injectFrame(wc, frame) {
  if (!TAKEOVER || !frame || excluded(wc, frame)) return;
  try {
    frame.executeJavaScript(installJs(!!offFor.get(wc.id))).catch(() => {});
  } catch {}
}

/** Player webview attached: inject into each frame as soon as it loads. */
function attach(wc) {
  if (!wc || wc.isDestroyed()) return;
  const { webFrameMain } = require("electron");
  wc.on("did-frame-finish-load", (_e, _isMain, processId, routingId) => {
    try {
      injectFrame(wc, webFrameMain.fromId(processId, routingId));
    } catch {}
  });
  wc.on("dom-ready", () => injectFrame(wc, wc.mainFrame));
  wc.once("destroyed", () => offFor.delete(wc.id));
}

async function frameStates(wc, off, autostart) {
  const frames = allFrames(wc);
  const results = await Promise.all(
    frames.map(async (f) => {
      try {
        if (!excluded(wc, f)) {
          // install if missing (frames created by script, SPA swaps)
          await f.executeJavaScript(installJs(off)).catch(() => {});
        }
        return { f, s: await f.executeJavaScript(STATE_JS(off, autostart)) };
      } catch {
        return { f, s: null };
      }
    }),
  );
  // the feature: playing beats paused, then the longest
  let best = null;
  for (const r of results) {
    if (!r.s) continue;
    const s = r.s;
    const score = (s.dur >= 90 || s.live ? 2 : 0) + (s.paused ? 0 : 1);
    if (!best || score > best.score || (score === best.score && s.dur > best.s.dur))
      best = { ...r, score };
  }
  return best;
}

function register() {
  ipcMain.handle("embed-state", async (_e, { id, off = false, autostart = false }) => {
    const wc = webContents.fromId(id);
    if (!wc || wc.isDestroyed()) return null;
    offFor.set(wc.id, !!off);
    const best = await frameStates(wc, !!off, !!autostart);
    return best ? best.s : null;
  });

  ipcMain.handle("embed-command", async (_e, { id, cmd }) => {
    const wc = webContents.fromId(id);
    if (!wc || wc.isDestroyed() || !cmd) return false;
    const best = await frameStates(wc, !!offFor.get(wc.id), false);
    const targets = best ? [best.f] : allFrames(wc);
    for (const f of targets) {
      try {
        if (await f.executeJavaScript(COMMAND_JS(cmd))) return true;
      } catch {}
    }
    return false;
  });
}

module.exports = { register, attach };
