// Embed takeover: runs in EVERY frame of a server's embed page (Android
// player WebView and the Windows <webview>). Once the main video is playing,
// everything the site draws (its controls, server lists, logos, ads, click
// traps) is hidden and the bare <video> fills the screen, so only
// Superstream's own controls are visible.
//
//  - nothing is hidden before the main video plays (the site's play button
//    must stay clickable for auto-start); the app shows a loading cover then
//  - the frame holding the video tells its parent which <iframe> it is, so
//    every level up to the top page keeps only that iframe
//  - window.__sbTakeoverOff = true (before load), or a {__sbTk:"off"}
//    message (any time, relayed to child frames) turns it off: "Use the
//    site's player"
//  - site subtitles drawn as HTML (JW, Plyr, video.js, Artplayer…) stay
//    visible above the video
//  - window.__sbTrackInfo(video) / __sbSelectTrack(video, kind, id): the
//    site player's audio + subtitle tracks for the Audio & Subtitles panel
// Plain ES5, no dependencies: it is injected as a string.
(function () {
  if (window.__sbTakeover) return;
  window.__sbTakeover = true;

  var STYLE_ID = "__sb_takeover";
  var off = !!window.__sbTakeoverOff;
  var active = false;
  var keptFrame = null; // <iframe> in this document that holds the video
  var keptVideo = null;

  var SUBS =
    ".jw-captions,.jw-text-track-container,.plyr__captions,.vjs-text-track-display," +
    ".art-subtitle,.dplayer-subtitle,.shaka-text-container,.vds-captions," +
    "media-captions,[class*='subtitle-text'],[class*='captions-window'],[class*='caption-window']";

  var CSS =
    "html,body{background:#000!important;overflow:hidden!important}" +
    // hide every element the site draws (visibility, so the video can opt back in)
    "body *{visibility:hidden!important;pointer-events:none!important;animation:none!important}" +
    // ancestors of the kept element must not clip / transform the fixed child
    "[data-sb-anc]{transform:none!important;filter:none!important;contain:none!important;" +
    "clip-path:none!important;perspective:none!important;opacity:1!important;" +
    "will-change:auto!important;mask:none!important;-webkit-mask:none!important}" +
    "[data-sb-keep]{visibility:visible!important;position:fixed!important;inset:0!important;" +
    "left:0!important;top:0!important;width:100vw!important;height:100vh!important;" +
    "max-width:none!important;max-height:none!important;min-width:0!important;min-height:0!important;" +
    "margin:0!important;padding:0!important;border:0!important;transform:none!important;" +
    "z-index:2147483646!important;background:#000!important;opacity:1!important;display:block!important}" +
    "video[data-sb-keep]{object-fit:contain!important}" +
    // "fill the screen" (phones, like Netflix's zoom): crop instead of letterbox
    "html[data-sb-fill] video[data-sb-keep]{object-fit:cover!important}" +
    "iframe[data-sb-keep]{pointer-events:auto!important}" +
    "video::-webkit-media-controls,video::-webkit-media-controls-enclosure," +
    "video::-webkit-media-controls-panel,video::-webkit-media-controls-overlay-play-button," +
    "video::-webkit-media-controls-start-playback-button{display:none!important;-webkit-appearance:none!important}" +
    SUBS.split(",").map(function (s) { return s + "," + s + " *"; }).join(",") +
    "{visibility:visible!important}" +
    SUBS + "{position:fixed!important;left:0!important;right:0!important;bottom:6vh!important;" +
    "top:auto!important;width:100%!important;z-index:2147483647!important;transform:none!important}";

  function mainVideo() {
    var vids = document.getElementsByTagName("video");
    var best = null;
    for (var i = 0; i < vids.length; i++) {
      var v = vids[i];
      var d = v.duration;
      // the feature, not a pre-roll ad / preview (live streams: Infinity)
      if (!(d >= 90)) continue;
      if (!(v.currentTime > 0.2 || !v.paused)) continue;
      if (!best || d > best.duration) best = v;
    }
    return best;
  }

  function style(on) {
    var el = document.getElementById(STYLE_ID);
    if (on && !el) {
      el = document.createElement("style");
      el.id = STYLE_ID;
      el.textContent = CSS;
      (document.head || document.documentElement).appendChild(el);
    } else if (!on && el) {
      el.parentNode.removeChild(el);
    }
  }

  function clearMarks() {
    var els = document.querySelectorAll("[data-sb-keep],[data-sb-anc]");
    for (var i = 0; i < els.length; i++) {
      els[i].removeAttribute("data-sb-keep");
      els[i].removeAttribute("data-sb-anc");
    }
  }

  function keep(el) {
    if (!el || el.getAttribute("data-sb-keep") != null) return;
    clearMarks();
    el.setAttribute("data-sb-keep", "");
    for (var p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      p.setAttribute("data-sb-anc", "");
    }
  }

  function tellParent() {
    if (window.parent === window) return;
    try {
      window.parent.postMessage({ __sbTk: "video" }, "*");
    } catch (e) {}
  }

  function activate(el) {
    if (off) return;
    keep(el);
    style(true);
    if (el.tagName === "VIDEO") {
      el.controls = false;
      el.removeAttribute("controls");
    }
    if (!active) {
      active = true;
      window.__sbTakeoverActive = true;
    }
    tellParent();
  }

  function deactivate() {
    active = false;
    window.__sbTakeoverActive = false;
    style(false);
    clearMarks();
  }

  function tick() {
    if (off) return;
    var v = mainVideo();
    if (v) {
      keptVideo = v;
      keptFrame = null;
      activate(v);
      return;
    }
    // kept video was removed (site switched source): wait for the new one
    if (keptVideo && !document.contains(keptVideo)) {
      keptVideo = null;
      if (!keptFrame) deactivate();
    }
    if (keptFrame) {
      if (!document.contains(keptFrame)) {
        keptFrame = null;
        deactivate();
      } else activate(keptFrame);
    }
  }

  window.addEventListener("message", function (e) {
    var d = e.data;
    if (!d || !d.__sbTk) return;
    if (d.__sbTk === "video") {
      if (off || keptVideo) return;
      var frames = document.getElementsByTagName("iframe");
      for (var i = 0; i < frames.length; i++) {
        if (frames[i].contentWindow === e.source) {
          keptFrame = frames[i];
          activate(frames[i]);
          return;
        }
      }
    } else if (d.__sbTk === "off" || d.__sbTk === "on") {
      off = d.__sbTk === "off";
      window.__sbTakeoverOff = off;
      if (off) deactivate();
      else tick();
      for (var j = 0; j < window.frames.length; j++) {
        try {
          window.frames[j].postMessage({ __sbTk: d.__sbTk }, "*");
        } catch (err) {}
      }
    }
  });

  /** Called by the app (top frame): turn takeover off/on everywhere. */
  window.__sbSetTakeover = function (on) {
    window.postMessage({ __sbTk: on ? "on" : "off" }, "*");
  };

  // ── Audio / subtitle tracks of the embed's own player ───────────────────
  // JW Player, hls.js (audio renditions), HTMLMediaElement audio/text tracks.
  var hlsObj = null;
  var hlsScanAt = 0;
  function findHls(v) {
    if (hlsObj && hlsObj.media === v) return hlsObj;
    // scanning window is not free: at most every 5 s while nothing is found
    if (Date.now() - hlsScanAt < 5000) return null;
    hlsScanAt = Date.now();
    try {
      for (var k in window) {
        var o;
        try { o = window[k]; } catch (e) { continue; }
        if (o && typeof o === "object" && o.media === v && o.audioTracks && typeof o.recoverMediaError === "function")
          return (hlsObj = o);
      }
    } catch (e) {}
    return null;
  }
  function jw() {
    try {
      var j = window.jwplayer && window.jwplayer();
      return j && j.getAudioTracks ? j : null;
    } catch (e) {
      return null;
    }
  }
  // ── Quality ──────────────────────────────────────────────────────────────
  // Vidrift documents a player API (vidrift.net/docs): vidrift:get-state is
  // answered with vidrift:state {quality, qualities:[{value,label}]}, and
  // vidrift:set {quality} picks one. The embed is our top page, so the
  // player's "parent" is this same window. Other servers: the resolutions of
  // the site's own player (hls.js levels, JW Player qualities).
  var vrState = null, vrAskedAt = 0;
  var VIDRIFT = /(^|\.)vidrift\.(net|in)$/.test(location.hostname);
  function vrAsk() {
    vrAskedAt = Date.now();
    try { window.postMessage({ type: "vidrift:get-state" }, location.origin); } catch (e) {}
  }
  if (VIDRIFT) {
    window.addEventListener("message", function (e) {
      var d = e.data;
      if (e.origin === location.origin && d && d.type === "vidrift:state") vrState = d;
    });
    vrAsk();
    setTimeout(vrAsk, 3000);
  }
  // Netflix-style class of a picture: widescreen crops count by width too
  // (1920x800 is 1080p), same buckets as the Android player.
  function qClass(w, h) {
    var eff = Math.max(h || 0, Math.round(((w || 0) * 9) / 16));
    if (eff >= 1800) return 2160;
    if (eff >= 1300) return 1440;
    if (eff >= 950) return 1080;
    if (eff >= 650) return 720;
    if (eff >= 420) return 480;
    if (eff >= 300) return 360;
    return h || 0;
  }
  function qLabel(h) {
    return h >= 2160 ? "4K (2160p)" : h >= 1440 ? "2K (1440p)" : h >= 1080 ? "Full HD (1080p)"
      : h >= 720 ? "HD (720p)" : h + "p";
  }
  function qFromLabel(s) {
    var m = /(\d{3,4})\s*p/i.exec(s || "");
    return m ? +m[1] : /4k/i.test(s || "") ? 2160 : /2k/i.test(s || "") ? 1440 : 0;
  }
  /** {list:[{id,label,selected}], height} or null when there is nothing to show. */
  function qualityInfo(v) {
    var out = [], i, cur = 0, top = 0;
    if (VIDRIFT) {
      if (!vrState && Date.now() - vrAskedAt > 5000) vrAsk();
      var qs = (vrState && vrState.qualities) || [];
      for (i = 0; i < qs.length; i++) {
        var hq = qFromLabel(qs[i].label), on = String(qs[i].value) === String(vrState.quality);
        top = Math.max(top, hq);
        if (on && hq) cur = hq;
        out.push({ id: "vq:" + qs[i].value, label: hq ? qLabel(hq) : qs[i].label, selected: on });
      }
      if (out.length) return { list: out, height: cur || top || qClass(v.videoWidth, v.videoHeight) };
    }
    var j = jw(), lv;
    if (j && j.getQualityLevels && (lv = j.getQualityLevels() || []).length >= 2) {
      var cq = j.getCurrentQuality ? j.getCurrentQuality() : -1;
      for (i = 0; i < lv.length; i++) {
        var hj = lv[i].height ? qClass(lv[i].width, lv[i].height) : qFromLabel(lv[i].label);
        top = Math.max(top, hj);
        if (i === cq && hj) cur = hj;
        out.push({ id: "jq:" + i, label: hj ? qLabel(hj) : lv[i].label || "Auto", selected: i === cq });
      }
      return { list: out, height: cur || top };
    }
    var h = hlsFor(v), seen = {};
    if (h && h.levels && h.levels.length >= 2) {
      var auto = h.autoLevelEnabled !== false && h.manualLevel === -1;
      // a fixed pick is marked at once, before hls.js has finished switching
      var want = !auto && h.manualLevel >= 0 ? h.manualLevel : h.currentLevel;
      out.push({ id: "hq:-1", label: "Auto", selected: auto });
      // highest first; one row per resolution class
      var idx = h.levels.map(function (l, k) { return k; }).sort(function (a, b) {
        return (h.levels[b].height || 0) - (h.levels[a].height || 0) || (h.levels[b].bitrate || 0) - (h.levels[a].bitrate || 0);
      });
      for (i = 0; i < idx.length; i++) {
        var L = h.levels[idx[i]], c = qClass(L.width, L.height);
        if (!c || seen[c]) continue;
        seen[c] = 1;
        top = Math.max(top, c);
        // several encodes of one resolution share a row: mark it if any is picked
        var same = h.levels[want] && qClass(h.levels[want].width, h.levels[want].height) === c;
        out.push({ id: "hq:" + idx[i], label: qLabel(c), selected: !auto && same });
      }
      var pl = h.levels[want];
      cur = pl ? qClass(pl.width, pl.height) : 0;
      return out.length > 2 ? { list: out, height: cur || top } : null;
    }
    return null;
  }
  function qualitySelect(v, kind, n, raw) {
    var j = jw(), h;
    if (kind === "vq") {
      try { window.postMessage({ type: "vidrift:set", quality: raw }, location.origin); } catch (e) {}
      setTimeout(vrAsk, 800);
    } else if (kind === "jq" && j && j.setCurrentQuality) j.setCurrentQuality(n);
    else if (kind === "hq" && (h = hlsFor(v))) {
      try { h.currentLevel = n; } catch (e) {} // -1 = automatic
    }
  }

  function langName(code) {
    if (!code) return "";
    try {
      return new Intl.DisplayNames(["en"], { type: "language" }).of(code);
    } catch (e) {
      return code;
    }
  }
  // Many embeds list their subtitle files in a JSON (…/subtitles.json →
  // {tracks:[{label, lang, url}]}) and draw captions themselves, so their
  // <track>s never get cues. Read that list and load files ourselves.
  var subList = null, subListUrl = null;
  function siteSubs() {
    if (subList || subListUrl) return subList;
    try {
      var es = performance.getEntriesByType("resource");
      for (var i = es.length - 1; i >= 0; i--) {
        if (/subtitles?(\.json|\?|$)|\/subs?\.json|captions?\.json/i.test(es[i].name) && !/\.(vtt|srt)(\?|$)/i.test(es[i].name)) {
          subListUrl = es[i].name;
          break;
        }
      }
    } catch (e) {}
    if (!subListUrl) return null;
    fetch(subListUrl, { credentials: "include" })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        var arr = Array.isArray(j) ? j : j.tracks || j.subtitles || j.captions || j.data || [];
        var out = [];
        for (var k = 0; k < arr.length; k++) {
          var x = arr[k], u = x && (x.url || x.file || x.src);
          if (!u) continue;
          out.push({
            url: new URL(u, subListUrl).href,
            label: x.label || x.name || langName(x.lang || x.language) || "Subtitles " + (out.length + 1),
            lang: x.lang || x.language || x.srclang || "",
          });
        }
        subList = out;
      })
      .catch(function () {});
    return null;
  }
  function toVtt(text) {
    text = String(text || "").replace(/\r/g, "");
    if (/^WEBVTT/.test(text)) return text;
    // SRT → WebVTT: comma decimal separators, drop cue numbers
    return "WEBVTT\n\n" + text.replace(/(\d\d:\d\d:\d\d),(\d\d\d)/g, "$1.$2").replace(/^\d+\n(?=\d\d:)/gm, "");
  }
  function vttTime(s) {
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = (s % 60).toFixed(3);
    return (h < 10 ? "0" : "") + h + ":" + (m < 10 ? "0" : "") + m + ":" + (x < 10 ? "0" : "") + x;
  }
  /** WebVTT text of a subtitle id from __sbTrackInfo ("sj:n" file, "tt:n" cues). cb(text|null, label, lang) */
  window.__sbFetchSubText = function (v, id, cb) {
    var p = String(id).split(":"), n = +p[1];
    if (p[0] === "sj" && subList && subList[n]) {
      var s = subList[n];
      fetch(s.url, { credentials: "include" })
        .then(function (r) { return r.text(); })
        .then(function (t) { cb(toVtt(t), s.label, s.lang); })
        .catch(function () { cb(null, s.label, s.lang); });
      return;
    }
    var tt = p[0] === "tt" && v.textTracks && v.textTracks[n];
    if (!tt) return cb(null, "Subtitles", "");
    var before = tt.mode, tries = 0;
    if (tt.mode === "disabled") tt.mode = "hidden";
    (function wait() {
      var cues = tt.cues;
      if (cues && cues.length > 3) {
        var out = "WEBVTT\n\n";
        for (var i = 0; i < cues.length; i++)
          out += vttTime(cues[i].startTime) + " --> " + vttTime(cues[i].endTime) + "\n" + (cues[i].text || "") + "\n\n";
        if (before === "disabled") tt.mode = "disabled";
        return cb(out, tt.label || "Subtitles", tt.language || "");
      }
      if (++tries > 32) return cb(null, tt.label || "Subtitles", tt.language || "");
      setTimeout(wait, 250);
    })();
  };
  // Show a subtitle file on the site's own <video> (native cue rendering).
  window.__sbCaptions = showSubOnVideo;
  function showSubOnVideo(v, vtt, label, lang) {
    var old = v.querySelector("track[data-sb-sub]");
    if (old) { URL.revokeObjectURL(old.src); old.parentNode.removeChild(old); }
    for (var i = 0; i < v.textTracks.length; i++) v.textTracks[i].mode = "disabled";
    if (!vtt) return;
    var tr = document.createElement("track");
    tr.setAttribute("data-sb-sub", "");
    tr.kind = "subtitles";
    tr.label = label || "Subtitles";
    tr.srclang = lang || "";
    tr.src = URL.createObjectURL(new Blob([vtt], { type: "text/vtt" }));
    v.appendChild(tr);
    tr.track.mode = "showing";
    v.__sbSubId = label;
  }

  // Some embeds get one file per dub from their own API
  // ({streams:[{name:"Orion · Tamil", url, type}]}) and only play one. List
  // those so the app can offer every language (it plays the picked file itself).
  var LANG_WORDS = /\b(original|hindi|tamil|telugu|malayalam|kannada|bengali|marathi|gujarati|punjabi|english|japanese|korean|chinese|spanish|french|german|italian|portuguese|russian|arabic|turkish)\b/i;
  var altStreams = null, altSeen = {};
  var SOURCE_API = /\/api\/(source|sources|stream|streams)\b/i;
  function parseStreams(j, base) {
    var arr = j && (j.streams || j.sources);
    if (!Array.isArray(arr)) return;
    var out = [], langs = {};
    for (var k = 0; k < arr.length; k++) {
      var s = arr[k], u = s && (s.url || s.file || s.src);
      var m = LANG_WORDS.exec(String((s && (s.name || s.label || s.language || s.lang)) || ""));
      if (!u || !m) continue;
      var label = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
      if (langs[label]) continue;
      langs[label] = 1;
      out.push({ label: label, url: new URL(u, base).href, type: String(s.type || "") });
    }
    if (out.length >= 2) altStreams = out;
  }
  // Catch the site's own request as it happens (Android injects this before
  // the page runs; sites may clear their resource timing list later).
  try {
    var origFetch = window.fetch;
    if (origFetch && !origFetch.__sb) {
      var sbFetch = function (input) {
        var p = origFetch.apply(this, arguments);
        try {
          var url = typeof input === "string" ? input : (input && input.url) || "";
          if (SOURCE_API.test(url)) {
            var abs = new URL(url, location.href).href;
            altSeen[abs] = 1;
            p.then(function (r) {
              r.clone().json().then(function (j) { parseStreams(j, abs); }).catch(function () {});
            }).catch(function () {});
          }
        } catch (e) {}
        return p;
      };
      sbFetch.__sb = 1;
      window.fetch = sbFetch;
    }
    var xo = XMLHttpRequest.prototype.open;
    if (!xo.__sb) {
      var sbOpen = function (m, url) {
        try {
          if (SOURCE_API.test(String(url))) {
            var abs = new URL(String(url), location.href).href, xhr = this;
            altSeen[abs] = 1;
            xhr.addEventListener("load", function () {
              try { parseStreams(JSON.parse(xhr.responseText), abs); } catch (e) {}
            });
          }
        } catch (e) {}
        return xo.apply(this, arguments);
      };
      sbOpen.__sb = 1;
      XMLHttpRequest.prototype.open = sbOpen;
    }
  } catch (e) {}
  // Sites that cache their source list in storage (e.g. "vidrift:src:<id>:movie:orion"):
  // use the entry whose key carries this page's title id.
  var storageScanned = false;
  function scanStorage() {
    storageScanned = true;
    var ids = (location.pathname + location.search).match(/\d{3,}/g) || [];
    [window.sessionStorage, window.localStorage].forEach(function (st) {
      try {
        for (var i = 0; st && i < st.length && !altStreams; i++) {
          var k = st.key(i);
          if (!ids.some(function (id) { return k.indexOf(id) >= 0; })) continue;
          var v = st.getItem(k);
          if (!v || v.length > 300000 || v.indexOf("streams") < 0) continue;
          try { parseStreams(JSON.parse(v), location.href); } catch (e) {}
        }
      } catch (e) {}
    });
  }
  // Windows injects after load: fall back to the resource list + one refetch.
  function siteStreams() {
    if (altStreams) return altStreams;
    scanStorage(); // cheap; the site may write its cache after we first look
    if (altStreams) return altStreams;
    try {
      var es = performance.getEntriesByType("resource");
      for (var i = 0; i < es.length; i++) {
        var n = es[i].name;
        if (altSeen[n] || !SOURCE_API.test(n)) continue;
        if (new URL(n).origin !== location.origin) continue;
        altSeen[n] = 1;
        (function (src) {
          (origFetch || fetch).call(window, src, { credentials: "include" })
            .then(function (r) { return r.json(); })
            .then(function (j) { parseStreams(j, src); })
            .catch(function () {});
        })(n);
      }
    } catch (e) {}
    return altStreams;
  }

  // ── Several languages inside one MPEG-TS stream (site's own web player) ──
  // Web players (hls.js) only play the first audio PID of each segment. Like
  // TsAudioSwapDataSource on Android: read the PMT once, then swap the PID
  // bytes of the chosen language into that first slot as segments arrive.
  var ts = { audio: null, slot: -1, target: -1 };
  function tsParse(u) {
    var pmt = -1;
    for (var p = 0; p + 188 <= u.length && p < 188 * 400; p += 188) {
      if (u[p] !== 0x47) return;
      if (!(u[p + 1] & 0x40)) continue;
      var pid = ((u[p + 1] & 0x1f) << 8) | u[p + 2];
      if (pid !== 0 && pid !== pmt) continue;
      var afc = (u[p + 3] >> 4) & 3, s = p + 4;
      if (!(afc & 1)) continue;
      if (afc & 2) s += 1 + u[p + 4];
      s += 1 + u[s];
      var end = Math.min(s + 3 + (((u[s + 1] & 0x0f) << 8) | u[s + 2]) - 4, p + 188);
      if (pid === 0) {
        for (var i = s + 8; i + 4 <= end; i += 4) {
          if ((u[i] << 8 | u[i + 1]) !== 0) { pmt = ((u[i + 2] & 0x1f) << 8) | u[i + 3]; break; }
        }
        continue;
      }
      var list = [];
      for (var j = s + 12 + (((u[s + 10] & 0x0f) << 8) | u[s + 11]); j + 5 <= end;) {
        var type = u[j], epid = ((u[j + 1] & 0x1f) << 8) | u[j + 2], esLen = ((u[j + 3] & 0x0f) << 8) | u[j + 4], lang = "";
        for (var d = j + 5; d + 2 <= Math.min(j + 5 + esLen, end); d += 2 + u[d + 1]) {
          if (u[d] === 0x0a && d + 5 <= end) lang = String.fromCharCode(u[d + 2], u[d + 3], u[d + 4]);
        }
        if ([0x03, 0x04, 0x0f, 0x11, 0x81, 0x87].indexOf(type) >= 0) list.push({ pid: epid, type: type, lang: lang });
        j += 5 + esLen;
      }
      list.sort(function (a, b) { return a.pid - b.pid; });
      var same = list.filter(function (x) { return list.length && x.type === list[0].type && (x.pid >> 8) === (list[0].pid >> 8); });
      if (same.length >= 2) { ts.audio = same; ts.slot = same[0].pid; }
      return;
    }
  }
  function tsSwap(u) {
    var t = ts.target, a = ts.slot;
    if (t <= 0 || a <= 0 || t === a) return;
    for (var p = 0; p + 188 <= u.length; p += 188) {
      if (u[p] !== 0x47) return;
      if ((u[p + 1] & 0x1f) !== (a >> 8)) continue;
      if (u[p + 2] === (a & 0xff)) u[p + 2] = t & 0xff;
      else if (u[p + 2] === (t & 0xff)) u[p + 2] = a & 0xff;
    }
  }
  function tsHandle(buf) {
    try {
      if (!(buf instanceof ArrayBuffer) || buf.byteLength < 376) return;
      var u = new Uint8Array(buf);
      if (u[0] !== 0x47 || u[188] !== 0x47) return;
      if (!ts.audio) tsParse(u);
      tsSwap(u);
    } catch (e) {}
  }
  try {
    var rd = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, "response");
    if (rd && rd.get && !rd.get.__sb) {
      var rget = function () {
        var r = rd.get.call(this);
        if (r instanceof ArrayBuffer && this.__sbTs !== r) { this.__sbTs = r; tsHandle(r); }
        return r;
      };
      rget.__sb = 1;
      Object.defineProperty(XMLHttpRequest.prototype, "response", { get: rget, configurable: true });
    }
    var ab = Response.prototype.arrayBuffer;
    if (ab && !ab.__sb) {
      var rab = function () {
        return ab.call(this).then(function (b) { tsHandle(b); return b; });
      };
      rab.__sb = 1;
      Response.prototype.arrayBuffer = rab;
    }
  } catch (e) {}
  // hls.js instances often live in a closure: catch one through its own event
  // method (called all the time, looked up on the prototype).
  var hlsSeen = [];
  function hookHls() {
    try {
      var H = window.Hls;
      if (!H || !H.prototype || !H.prototype.trigger || H.prototype.trigger.__sb) return;
      var tr = H.prototype.trigger;
      var htr = function () {
        if (hlsSeen.indexOf(this) < 0) hlsSeen.push(this);
        return tr.apply(this, arguments);
      };
      htr.__sb = 1;
      H.prototype.trigger = htr;
    } catch (e) {}
  }
  hookHls();
  setTimeout(hookHls, 1500); // page scripts may define Hls after us (Android injects first)
  function hlsFor(v) {
    for (var i = 0; i < hlsSeen.length; i++) if (hlsSeen[i].media === v) return hlsSeen[i];
    return findHls(v);
  }
  /**
   * Switch the language. hls.js reloads from the current position on an
   * immediate level switch (it flushes and refetches), so new segments arrive
   * in the new language. Without a reachable hls.js, nothing is dropped: the
   * change starts after what is already buffered (never stall playback).
   */
  function tsSelect(v, pid) {
    ts.target = pid === ts.slot ? -1 : pid;
    var h = hlsFor(v);
    if (!h) return;
    try {
      var lvl = h.currentLevel >= 0 ? h.currentLevel : Math.max(0, h.loadLevel);
      h.currentLevel = lvl; // immediate switch: flush + reload here
    } catch (e) {}
  }

  // The site's own audio menu (buttons with data-audio="N" named by language):
  // the app presses one and plays the file the site then loads.
  function domAudio() {
    var els = document.querySelectorAll("[data-audio]"), out = [], seen = {};
    for (var i = 0; i < els.length; i++) {
      var el = els[i], m = LANG_WORDS.exec(el.textContent || "");
      if (!m) continue;
      var label = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
      if (seen[label]) continue;
      seen[label] = 1;
      var cls = String(el.className && el.className.baseVal != null ? el.className.baseVal : el.className || "");
      out.push({
        label: label,
        url: "",
        type: "",
        dom: el.getAttribute("data-audio"),
        selected: /\b(active|selected|current|checked|is-active)\b/.test(cls) ||
          el.getAttribute("aria-checked") === "true" || el.getAttribute("aria-selected") === "true",
      });
    }
    return out.length >= 2 ? out : null;
  }
  function longestVideo() {
    var vids = document.getElementsByTagName("video"), best = null;
    for (var i = 0; i < vids.length; i++) {
      if (!best || (vids[i].duration || 0) > (best.duration || 0)) best = vids[i];
    }
    return best;
  }
  window.__sbClickAudio = function (dom) {
    var el = document.querySelector('[data-audio="' + String(dom).replace(/"/g, "") + '"]');
    if (!el) return false;
    // the site restarts the new dub's file from 0:00: come back to where we were
    var v0 = longestVideo(), at = v0 ? v0.currentTime : 0, oldSrc = v0 ? v0.currentSrc : "";
    var wasPlaying = !!v0 && !v0.paused && !window.__sbNativeOn;
    try { el.click(); } catch (e) { return false; }
    // Some sites swap the file but leave the element stuck (readyState 0) and
    // paused at 0:00: reload it, return to the same time, keep playing.
    var tries = 0, kicked = false;
    (function back() {
      var v = longestVideo();
      if (v && v.currentSrc && v.currentSrc !== oldSrc) {
        if (v.readyState === 0 && !kicked && tries > 6) {
          kicked = true;
          try { v.load(); } catch (e) {}
        }
        if (at > 5 && Math.abs(v.currentTime - at) > 5) {
          try { v.currentTime = at; } catch (e) {}
        }
        if (wasPlaying && v.paused) {
          var p = v.play();
          if (p && p.catch) p.catch(function () {});
        }
        if (v.readyState >= 2 && (at <= 5 || Math.abs(v.currentTime - at) <= 5)) return;
      }
      if (++tries < 80) setTimeout(back, 500);
    })();
    return true;
  };

  window.__sbTrackInfo = function (v) {
    var a = [], t = [], j = jw(), h, i;
    var alt = siteStreams() || domAudio();
    if (j) {
      var at = j.getAudioTracks() || [], ca = j.getCurrentAudioTrack();
      for (i = 0; i < at.length; i++)
        a.push({ id: "jw:" + i, label: at[i].name || at[i].label || langName(at[i].language) || "Audio " + (i + 1), selected: i === ca });
      var cl = (j.getCaptionsList && j.getCaptionsList()) || [], cc = j.getCurrentCaptions ? j.getCurrentCaptions() : 0;
      for (i = 0; i < cl.length; i++)
        t.push({ id: "jwc:" + i, label: i === 0 ? "Off" : cl[i].label || "Subtitles " + i, selected: i === cc });
    }
    if (!a.length && (h = findHls(v)) && h.audioTracks.length) {
      for (i = 0; i < h.audioTracks.length; i++) {
        var x = h.audioTracks[i];
        a.push({ id: "hls:" + i, label: x.name || langName(x.lang) || "Audio " + (i + 1), selected: i === h.audioTrack });
      }
    }
    if (!a.length && v.audioTracks && v.audioTracks.length) {
      for (i = 0; i < v.audioTracks.length; i++) {
        var y = v.audioTracks[i];
        a.push({ id: "va:" + i, label: y.label || langName(y.language) || "Audio " + (i + 1), selected: !!y.enabled });
      }
    }
    var sj = siteSubs();
    if (!t.length && sj && sj.length) {
      t.push({ id: "off", label: "Off", selected: !v.__sbSubId });
      for (i = 0; i < sj.length; i++) t.push({ id: "sj:" + i, label: sj[i].label, selected: v.__sbSubId === sj[i].label });
    }
    if (!a.length && ts.audio) {
      var playing = ts.target > 0 ? ts.target : ts.slot;
      for (i = 0; i < ts.audio.length; i++) {
        var st = ts.audio[i];
        a.push({ id: "ts:" + st.pid, label: langName(st.lang) || "Audio " + (i + 1), selected: st.pid === playing });
      }
    }
    if (!t.length && v.textTracks) {
      var any = false, list = [];
      for (i = 0; i < v.textTracks.length; i++) {
        var tt = v.textTracks[i];
        if (tt.kind !== "subtitles" && tt.kind !== "captions") continue;
        if (tt.label && v.querySelector("track[data-sb-sub]") && v.querySelector("track[data-sb-sub]").track === tt) continue;
        // our own copy of this track (see showSubOnVideo) counts as this one
        var on = tt.mode === "showing" || (!!v.__sbSubId && v.__sbSubId === tt.label);
        any = any || on;
        list.push({ id: "tt:" + i, label: tt.label || langName(tt.language) || "Subtitles " + (list.length + 1), selected: on });
      }
      if (list.length) t = [{ id: "off", label: "Off", selected: !any }].concat(list);
    }
    var res = { audio: a, text: t };
    var q = null;
    try { q = qualityInfo(v); } catch (e) {}
    if (q) {
      res.quality = q.list;
      res.maxHeight = q.height || 0;
    }
    if (alt) {
      res.alt = alt.map(function (s, k) {
        return { id: "alt:" + k, label: s.label, url: s.url, type: s.type, dom: s.dom || null, selected: !!s.selected };
      });
    }
    return res;
  };
  window.__sbSelectTrack = function (v, kind, id) {
    var p = String(id).split(":"), n = +p[1], j = jw(), h, i;
    // the site's own dub button (data-audio="…"): the site's player switches language
    if (p[0] === "dom") { window.__sbClickAudio(String(id).slice(4)); return; }
    if (p[0] === "vq" || p[0] === "jq" || p[0] === "hq") { qualitySelect(v, p[0], n, String(id).slice(3)); return; }
    if (p[0] === "ts") { tsSelect(v, n); return; }
    if (p[0] === "jw" && j) j.setCurrentAudioTrack(n);
    else if (p[0] === "jwc" && j) j.setCurrentCaptions(n);
    else if (p[0] === "hls" && (h = findHls(v))) h.audioTrack = n;
    else if (p[0] === "va") for (i = 0; i < v.audioTracks.length; i++) v.audioTracks[i].enabled = i === n;
    else if (kind === "text" && (p[0] === "sj" || p[0] === "tt")) {
      // load the lines ourselves and show them on the video
      window.__sbFetchSubText(v, id, function (vtt, label, lang) { showSubOnVideo(v, vtt, label, lang); });
    } else if (kind === "text") {
      showSubOnVideo(v, null);
      v.__sbSubId = null;
    }
  };

  setInterval(tick, 400);
})();
