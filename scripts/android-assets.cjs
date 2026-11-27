// Writes dist/player-config.json for the Android StreamPlayer plugin, built
// from the same data the desktop main process uses, so ad blocking, popup
// handling and per-site CSS stay in sync between platforms.
// Run after `vite build`, before `cap sync android`.
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const blocked = require(path.join(root, "src/shared/blocklist.json"));
const popupStubHosts = require(path.join(root, "src/shared/popupStubHosts.json"));
const { SITE_RULES } = require(path.join(root, "src/ipc/siteTweaks.js"));

const config = {
  blocked,
  popupStubHosts,
  siteRules: SITE_RULES.map(({ hosts, css }) => ({ hosts, css })),
};

const out = path.join(root, "dist", "player-config.json");
fs.writeFileSync(out, JSON.stringify(config));
console.log(
  `player-config.json: ${blocked.length} block rules, ${SITE_RULES.length} site rules`,
);
