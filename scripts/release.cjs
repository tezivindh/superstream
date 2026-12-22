// Used by the release workflow. Only the signing job receives a private key.
const fs = require("node:fs");
const crypto = require("node:crypto");
const { version, authenticate } = require("../src/ipc/release");
const pkg = require("../package.json");
const v = pkg.version;
version(v);
const preview = process.env.GITHUB_REF_TYPE === "branch" || process.env.GITHUB_EVENT_NAME === "workflow_dispatch";
const androidOnly = process.env.GITHUB_REF_NAME === "android-v" + v;
if (!preview && !androidOnly && process.env.GITHUB_REF_NAME !== "v" + v) throw Error("Tag must match package.json");
const key = preview && !process.env.UPDATE_PUBLIC_KEY ? null : crypto.createPublicKey(process.env.UPDATE_PUBLIC_KEY);
if (key && key.asymmetricKeyType !== "ed25519") throw Error("Expected Ed25519 public key");
const targets = {
  win: ["win-x64.exe"],
  mac: ["mac-universal.dmg"],
  linux: ["linux-x64.AppImage","linux-x64.deb","linux-x64.rpm","linux-x64.pacman"],
};
for (const os of ["win","linux"]) targets[os+"arm"] = targets[os].map(t => t.replace("x64","arm64"));
const name = suffix => "Superstream-" + v + "-" + suffix;
const action = process.argv[2];
if (action === "configure") {
  if (key) pkg.updatePublicKey = key.export({type:"spki",format:"pem"});
  fs.writeFileSync("package.json",JSON.stringify(pkg,null,2));
} else if (targets[action]) {
  fs.mkdirSync("out",{recursive:true});
  for (const target of targets[action]) {
    const ext = target.slice(target.lastIndexOf("."));
    const matches = fs.readdirSync("dist").filter(f => f.endsWith(ext));
    if (matches.length !== 1) throw Error("Expected one " + ext + " package");
    fs.copyFileSync("dist/"+matches[0],"out/"+name(target));
  }
} else if (action === "sign") {
  const files = androidOnly ? [] : Object.values(targets).flat().map(name);
  files.push("Superstream-"+v+".apk");
  const sums = [];
  for (const file of files) {
    const hash = crypto.createHash("sha256").update(fs.readFileSync("out/"+file)).digest("hex");
    const line = hash + "  " + file + "\n";
    const sig = crypto.sign(null,Buffer.from(line),process.env.UPDATE_PRIVATE_KEY);
    authenticate({hash,name:file},key,sig);
    fs.writeFileSync("out/"+file+".sig",sig);
    sums.push(line);
  }
  fs.writeFileSync("out/SHA256SUMS",sums.join(""));
} else throw Error("Unknown release step");
