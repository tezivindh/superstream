const { app, ipcMain, Notification } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");
const { spawn, execFile, spawnSync } = require("node:child_process");
const release = require("./release");
const run = promisify(execFile);
const win = process.platform === "win32";
const mac = process.platform === "darwin";
const current = app.getVersion();
const dir = path.join(app.getPath("userData"), "release-cache");
const cache = path.join(dir, "release.json");
const failure = path.join(dir, "failure.txt");
const marker = path.join(dir, "started");
const background = "--background-update";
let state = { current, phase: "idle" };
let ready, checking, retry, retryAt = 0, attempts = 0, installing = false;
let pending = process.argv.includes(background);
const set = (phase, extra) => state = { ...state, phase, ...extra };
const fail = e => set("error", { error: e.message || String(e) });

function target() {
  if (mac) return "mac-universal.dmg";
  if (win) return "win-" + process.arch + ".exe";
  const formats = [["dpkg-query", "-S", "deb"], ["rpm","-qf","rpm"], ["pacman","-Qo","pacman"]];
  const ext = process.env.APPIMAGE ? "AppImage" : formats.find(([cmd, flag]) =>
    spawnSync(cmd, [flag, process.execPath], {timeout:3000}).status === 0)?.[2];
  if (!ext) throw Error("Cannot identify the installed Linux package");
  return "linux-" + process.arch + "." + ext;
}

function readCache() {
  try { return JSON.parse(fs.readFileSync(cache, "utf8")); } catch { return {}; }
}

async function prepare(r, offline = false) {
  const info = release.select(r, current, target());
  state = { current, latest: info.latest, notes: info.notes, size: info.size, phase: "available" };
  if (!info.name) { ready = null; set("latest"); return; }
  const file = path.join(dir, info.name);
  const sig = file + ".sig";
  const key = require("../../package.json").updatePublicKey;
  if (!key || !app.isPackaged) throw Error("This build has no trusted release signing key");
  if (!fs.existsSync(sig)) {
    if (offline) throw Error("Connect to verify this release");
    const response = await release.request(info.url + ".sig");
    const signature = Buffer.from(await response.arrayBuffer());
    release.authenticate(info, key, signature);
    fs.writeFileSync(sig, signature);
  }
  try { release.authenticate(info, key, fs.readFileSync(sig)); }
  catch (e) { fs.unlinkSync(sig); throw e; }
  if (offline && !fs.existsSync(file)) throw Error("No cached installer");
  if (!fs.existsSync(file)) {
    set("downloading", { bytes: 0, speed: 0 });
    await release.download(file, info, (bytes,speed) => set("downloading", { bytes, speed }));
  }
  set("verifying");
  await release.verify(file, info);
  ready = { file, info };
  set("ready");
  if (!fs.existsSync(file + ".notified") && Notification.isSupported()) {
    const note = new Notification({ title:"Superstream " + info.latest, body:"Update ready to install" });
    note.on("click", () => { if (pending) { app.relaunch({args:[]}); app.quit(); } else app.focus(); });
    note.show();
    fs.writeFileSync(file + ".notified", "");
  }
}

async function refresh() {
  const cached = readCache();
  retryAt = Math.max(retryAt, cached.retryAt || 0);
  let data;
  try {
    if (Date.now() < retryAt) throw Error("GitHub rate limit. Retry after " + new Date(retryAt).toLocaleTimeString());
    const res = await release.request(release.api, cached.etag ? {"If-None-Match":cached.etag} : {});
    data = res.status === 304 ? cached.data : await res.json();
    if (data.draft || data.prerelease ||
        release.version(data.tag_name) < release.version(cached.data?.tag_name || "0.0.0"))
      throw Error("Refusing an older or unstable release");
    fs.writeFileSync(cache + ".tmp", JSON.stringify({data, etag:res.headers.get("etag")}));
    fs.renameSync(cache + ".tmp",cache);
  } catch (e) {
    retryAt = e.retryAt || retryAt;
    if (e.retryAt) fs.writeFileSync(cache,JSON.stringify({ ...cached, retryAt }));
    if (cached.data && release.version(cached.data.tag_name) > release.version(current)) {
      try { await prepare(cached.data,true); set("ready",{warning:e.message}); return; } catch {}
    }
    throw e;
  }
  ready = null;
  await prepare(data);
}

function check() {
  if (checking || installing) return checking;
  clearTimeout(retry);
  set("checking", { error:null, warning:null });
  checking = refresh().then(() => { attempts = 0; }).catch(e => {
    fail(e);
    retry = setTimeout(check, Math.max(retryAt - Date.now(), Math.min(900000, 5000 * 2 ** attempts++)));
  }).finally(() => { checking = null; });
  return checking;
}

async function replaceMacBundle(file, version) {
  const bundle = path.resolve(process.execPath, "../../..");
  if (path.basename(bundle) !== "Superstream.app" || fs.lstatSync(bundle).isSymbolicLink())
    throw Error("Move Superstream.app to Applications before updating.");
  const parent = path.dirname(bundle);
  const stage = await fs.promises.mkdtemp(path.join(parent,".superstream-"));
  const mount = path.join(stage,"volume");
  const next = path.join(stage,"Superstream.app");
  const old = path.join(stage,"previous.app");
  await run("/usr/bin/hdiutil",["attach",file,"-readonly","-nobrowse","-mountpoint",mount]);
  try {
    await run("/usr/bin/ditto",[path.join(mount,"Superstream.app"),next]);
    await run("/usr/bin/codesign",["--verify","--deep","--strict",next]);
    const read = async field => (await run("/usr/libexec/PlistBuddy",["-c","Print :"+field,path.join(next,"Contents/Info.plist")])).stdout.trim();
    if (await read("CFBundleIdentifier") !== "app.superstream.desktop" ||
        await read("CFBundleShortVersionString") !== version) throw Error("Unexpected macOS bundle identity");
  } finally { await run("/usr/bin/hdiutil",["detach",mount]); }
  await fs.promises.rename(bundle,old);
  try { await fs.promises.rename(next,bundle); }
  catch (e) { await fs.promises.rename(old,bundle); throw e; }
  // Keep the previous bundle for recovery until macOS moves it to Trash.
  await require("electron").shell.trashItem(stage).catch(()=>{});
  app.relaunch();
}

async function install(quit) {
  if (installing) return;
  if (!ready || checking) await check();
  if (!ready || installing) return;
  installing = true;
  clearTimeout(retry);
  const {file,info} = ready;
  try {
    set("verifying");
    await release.verify(file,info);
    set("installing");
    if (win) {
      const helper = path.join(dir,"install.ps1");
      fs.copyFileSync(path.join(__dirname,"install.ps1"),helper);
      const child = spawn(path.join(process.env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe"),
        ["-NoProfile","-NonInteractive","-ExecutionPolicy","RemoteSigned","-File",helper,process.execPath,file,info.hash,info.latest],
        { detached:true, windowsHide:true, cwd:dir, stdio:"ignore" });
      await new Promise((ok,bad) => { child.once("error",bad); child.once("spawn",ok); });
      const signal = path.join(dir, "helper-" + child.pid);
      while (!fs.existsSync(signal)) {
        if (child.exitCode !== null || child.signalCode)
          throw Error("Windows could not start the updater. Check PowerShell policy and installation permissions.");
        await new Promise(resolve => setTimeout(resolve,100));
      }
      fs.unlinkSync(signal);
      child.unref();
    } else if (mac) {
      await replaceMacBundle(file,info.latest);
    } else if (process.env.APPIMAGE) {
      const dest = process.env.APPIMAGE;
      await fs.promises.copyFile(file,dest+".new");
      await release.verify(dest+".new",info);
      fs.chmodSync(dest+".new",0o755);
      fs.renameSync(dest+".new",dest);
      app.relaunch({ execPath:dest, args:[] });
    } else {
      const cmd = {deb:["apt","install","-y"],rpm:["dnf","install","-y"],pacman:["pacman","-U","--noconfirm"]}[path.extname(file).slice(1)];
      await run("pkexec",[...cmd,file]);
      app.relaunch();
    }
    set("restarting");
    quit();
  } catch (e) { ready = null; fail(e); }
  finally { installing = false; }
}

function schedule() {
  const exe = process.env.APPIMAGE || process.execPath;
  if (!app.isPackaged || /[\r\n"%]/.test(exe)) return;
  if (win) {
    execFile("schtasks.exe",["/Create","/F","/SC","MINUTE","/MO","30","/TN",
      "Superstream Updates " + require("os").userInfo().username,"/TR",'"'+exe+'" '+background,"/IT"],{windowsHide:true},
      e => { if (e) console.warn(e.message); });
  } else if (mac) {
    const agents = path.join(app.getPath("home"),"Library/LaunchAgents");
    fs.mkdirSync(agents,{recursive:true});
    const plist = path.join(agents,"app.superstream.updates.plist");
    const xml = '<plist version="1.0"><dict><key>Label</key><string>app.superstream.updates</string><key>StartInterval</key><integer>1800</integer><key>ProgramArguments</key><array><string>'+exe.replaceAll("&","&amp;").replaceAll("<","&lt;")+'</string><string>'+background+'</string></array></dict></plist>';
    if (!fs.existsSync(plist) || fs.readFileSync(plist,"utf8") !== xml) {
      fs.writeFileSync(plist,xml);
      execFile("launchctl",["load",plist]);
    }
  } else {
    const units = path.join(app.getPath("home"),".config/systemd/user");
    fs.mkdirSync(units,{recursive:true});
    fs.writeFileSync(path.join(units,"superstream-update.service"),'[Service]\nExecStart="'+exe+'" '+background+'\n');
    fs.writeFileSync(path.join(units,"superstream-update.timer"),"[Timer]\nOnStartupSec=5min\nOnUnitActiveSec=30min\n[Install]\nWantedBy=timers.target\n");
    execFile("systemctl",["--user","daemon-reload"], e => {
      if (!e) execFile("systemctl",["--user","enable","--now","superstream-update.timer"]);
    });
  }
}

function start(getWindow,createWindow,quit) {
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  for (const name of fs.readdirSync(dir)) {
    const match = /^Superstream-(\d+\.\d+\.\d+)-/.exec(name);
    if (match && release.version(match[1]) <= release.version(current) && !(win && name.endsWith(".exe") && fs.existsSync(path.join(dir,"install.ps1"))))
      fs.rmSync(path.join(dir,name),{force:true});
  }
  ipcMain.handle("updater", (e, action) => {
    if (e.sender !== getWindow()?.webContents || e.senderFrame !== e.sender.mainFrame) throw Error("Invalid update request");
    if (action === "install") void install(quit);
    if (action === "check") void check();
    if (action === "mounted" && win) fs.writeFileSync(marker,current);
    return state;
  });
  if (!pending) {
    createWindow();
    try { schedule(); } catch(e) { console.warn(e.message); }
  } else if (mac) app.dock.hide();
  if (!pending && fs.existsSync(failure)) {
    fail(Error(fs.readFileSync(failure,"utf8")));
    fs.unlinkSync(failure);
  } else check().finally(() => { if (pending) setTimeout(() => { if (pending) app.quit(); },3000); });
  setInterval(() => { check(); }, 1800000);
}
function activate(argv,createWindow) {
  if (argv.includes(background)) return false;
  if (pending) { pending = false; if (mac) app.dock.show(); if (app.isReady()) createWindow(); }
  return true;
}
module.exports = { start,activate };
