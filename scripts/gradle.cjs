// Runs the Android Gradle wrapper with this machine's JDK.
// Capacitor 8 needs JDK 21+. Set it per machine in android/local.properties
// (git-ignored), e.g.   java.home=C\:/Program Files/Java/jdk-23
// or via the JAVA_HOME environment variable.
//   node scripts/gradle.cjs assembleRelease
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const androidDir = path.join(__dirname, "..", "android");
const env = { ...process.env };
try {
  const props = fs.readFileSync(path.join(androidDir, "local.properties"), "utf8");
  const m = props.match(/^\s*java\.home\s*=\s*(.+)$/m);
  if (m) env.JAVA_HOME = m[1].trim().replace(/\\(.)/g, "$1"); // unescape C\:
} catch {
  // no local.properties: fall back to JAVA_HOME
}

const win = process.platform === "win32";
// Full path: some shells don't run programs from the current folder by name.
const wrapper = path.join(androidDir, win ? "gradlew.bat" : "gradlew");
const res = spawnSync(win ? `"${wrapper}"` : wrapper, process.argv.slice(2), {
  cwd: androidDir,
  env,
  stdio: "inherit",
  shell: win,
});
process.exit(res.status ?? 1);
