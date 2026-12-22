const fs = require("node:fs");
const crypto = require("node:crypto");
const { pipeline } = require("node:stream/promises");
const repo = "tezivindh/superstream";
const api = "https://api.github.com/repos/" + repo + "/releases/latest";

function version(raw) {
  if (!/^v?(0|[1-9]\d{0,4})\.(0|[1-9]\d?)\.(0|[1-9]\d?)$/.test(raw))
    throw Error("Expected a stable x.y.z version");
  const [major, minor, patch] = raw.replace(/^v/, "").split(".").map(Number);
  return major * 10000 + minor * 100 + patch;
}

function select(r, current, target) {
  if (r.draft || r.prerelease) throw Error("Expected a published stable release");
  const latest = r.tag_name.replace(/^v/, "");
  const info = { latest, current, notes: r.body || "" };
  if (version(r.tag_name) <= version(current)) return info;
  const name = "Superstream-" + latest + "-" + target;
  const asset = r.assets.find(a => a.name === name);
  if (!asset) throw Error("Release " + latest + " has no " + target + " package");
  if (!/^sha256:[a-f0-9]{64}$/.test(asset.digest) ||
      !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > 2 ** 31)
    throw Error("Invalid release checksum or size");
  return { ...info, name, size: asset.size, hash: asset.digest.slice(7),
    url: "https://github.com/" + repo + "/releases/download/" + r.tag_name + "/" + name };
}

async function request(url, headers = {}) {
  for (let n = 0; n < 5; n++) {
    const u = new URL(url);
    if (u.protocol !== "https:" || !["api.github.com","github.com","release-assets.githubusercontent.com","objects.githubusercontent.com"].includes(u.host))
      throw Error("Unexpected release host");
    const res = await fetch(u, { headers, redirect: "manual", signal: AbortSignal.timeout(u.host === "api.github.com" ? 15000 : 600000) });
    if (res.status === 304 || res.ok) return res;
    await res.body?.cancel();
    if (res.status >= 300 && res.status < 400 && res.headers.has("location")) {
      url = new URL(res.headers.get("location"), u);
      continue;
    }
    const error = Error("GitHub returned HTTP " + res.status);
    if ([403,429].includes(res.status)) error.retryAt = Date.now() +
      Math.max(60000, Number(res.headers.get("retry-after")) * 1000,
        Number(res.headers.get("x-ratelimit-reset")) * 1000 - Date.now());
    throw error;
  }
  throw Error("Too many GitHub redirects");
}

function authenticate(info, key, signature) {
  const message = Buffer.from(info.hash + "  " + info.name + "\n");
  if (!crypto.verify(null, message, key, signature)) throw Error("Invalid publisher signature");
}

async function verify(file, info) {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  if (hash.digest("hex") !== info.hash || fs.statSync(file).size !== info.size) {
    fs.unlinkSync(file);
    throw Error("Corrupt update deleted. Retry to download a clean copy.");
  }
}

async function download(file, info, progress, get = request) {
  if (fs.existsSync(file)) return;
  const partial = file + ".part";
  let start = fs.existsSync(partial) ? fs.statSync(partial).size : 0;
  if (start > info.size) { fs.unlinkSync(partial); start = 0; }
  if (start < info.size) {
    const res = await get(info.url, start ? { Range: "bytes=" + start + "-" } : {});
    if (res.status === 200) start = 0;
    else if (res.status !== 206 || res.headers.get("content-range") !==
      "bytes " + start + "-" + (info.size - 1) + "/" + info.size) {
      await res.body?.cancel();
      throw Error("Unexpected download range");
    }
    let bytes = start;
    const time = Date.now();
    await pipeline(res.body, async function* (source) {
      for await (const chunk of source) {
        bytes += chunk.length;
        if (bytes > info.size) throw Error("Package larger than expected");
        progress(bytes, (bytes - start) * 1000 / Math.max(Date.now() - time, 1));
        yield chunk;
      }
    }, fs.createWriteStream(partial, { flags: start ? "a" : "w", mode: 0o600 }));
    if (bytes !== info.size) throw Error("Download interrupted");
  }
  fs.renameSync(partial, file);
}
module.exports = { api, select, version, request, download, verify, authenticate };
