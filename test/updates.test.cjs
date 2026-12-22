const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { version, select, authenticate, download, verify, request } = require("../src/ipc/release");
const data = Buffer.from("verified bytes");
const startHelper = require("../src/ipc/startHelper");
test("Windows retries busy launches but starts only one helper", async () => {
  const { EventEmitter } = require("node:events");
  let count = 0;
  const child = await startHelper("helper", [], ".", (_, args, opts) => {
    assert.equal(opts.detached, count === 0);
    const busy = Object.assign(Error("spawn EBUSY"), { code:"EBUSY" });
    if (++count === 1) throw busy;
    const proc = new EventEmitter();
    process.nextTick(() => count === 2 ? proc.emit("error", busy) : proc.emit("spawn"));
    return proc;
  });
  assert.ok(child);
  assert.equal(count, 3);
  await assert.rejects(startHelper("helper", [], ".", () => { throw Error("permission denied"); }), /permission denied/);
});
const hash = crypto.createHash("sha256").update(data).digest("hex");
const info = {name:"Superstream-2.0.0-win-x64.exe", hash, size:data.length};
const release = { tag_name:"v2.0.0", assets:[{...info,digest:"sha256:"+hash}] };
const target = "win-x64.exe";
function dest(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"superstream-test-"));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  return path.join(dir,"package");
}

test("versions match Android code and refuse ambiguous or unstable tags", () => {
  assert.equal(version("v1.10.9"),11009);
  for (const bad of ["1.100.0","2.0.0-beta","1.2.3.4","01.0.0","1.2","1.2.100","v1.2.a"])
    assert.throws(() => version(bad));
  for (const flag of ["prerelease","draft"])
    assert.throws(() => select({...release,[flag]:true},"1.0.0",target));
});
test("same and older releases never select a package", () => {
  for (const current of ["2.0.0","2.0.1"]) assert.equal(select(release,current,target).name,undefined);
});
test("selects only exact architecture and validates digest", () => {
  assert.equal(select(release,"1.0.0",target).hash,hash);
  assert.throws(() => select(release,"1.0.0","win-arm64.exe"));
  assert.throws(() => select({...release,assets:[info]},"1.0.0",target));
});
test("refuses insecure or unrelated endpoints", async () => {
  await assert.rejects(request("http://github.com"));
  await assert.rejects(request("https://github.com.example.com"));
});
test("signature binds bytes, version and target", () => {
  const {publicKey, privateKey} = crypto.generateKeyPairSync("ed25519");
  const sig = crypto.sign(null, Buffer.from(hash+"  "+info.name+"\n"),privateKey);
  authenticate(info,publicKey,sig);
  assert.throws(() => authenticate({...info,name:"another.exe"},publicKey,sig));
  assert.throws(() => authenticate({...info,hash:"0".repeat(64)},publicKey,sig));
});
test("resumes partial file, reuses verified file without networking", async t => {
  const file = dest(t);
  await assert.rejects(download(file,info,()=>{},async()=>new Response(data.subarray(0,4))), /interrupted/);
  await download(file,info,()=>{},async (_,headers) => {
    assert.equal(headers.Range,"bytes=4-");
    return new Response(data.subarray(4),{status:206,headers:{"Content-Range":"bytes 4-13/14"}});
  });
  await verify(file,info);
  await download(file,info,()=>{},assert.fail);
});
test("ignored range restarts safely and invalid range is refused", async t => {
  const file = dest(t);
  fs.writeFileSync(file+".part","bad");
  await assert.rejects(download(file,info,()=>{},async()=>new Response(data,{status:206})),/range/);
  await download(file,info,()=>{},async()=>new Response(data));
  await verify(file,info);
});
test("tampered cached package is deleted before installation", async t => {
  const file = dest(t);
  fs.writeFileSync(file,Buffer.alloc(data.length));
  await assert.rejects(verify(file,info), /Corrupt/);
  assert.equal(fs.existsSync(file),false);
});
