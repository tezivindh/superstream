const { spawn } = require("node:child_process");
const { setTimeout: wait } = require("node:timers/promises");

// Retry only a failed launch. Once PowerShell starts, it owns the install.
module.exports = async function startHelper(exe, args, cwd, launch = spawn) {
  for (let attempt = 0; ; attempt++) {
    try {
      const child = launch(exe, args, {
        detached: attempt === 0, windowsHide: true, cwd, stdio: "ignore",
      });
      await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("spawn", resolve);
      });
      return child;
    } catch (error) {
      if (error.code !== "EBUSY") throw error;
      if (attempt === 4)
        throw Error("Windows is busy. Close other installers and retry, or download the installer manually.");
      await wait(250 * 2 ** attempt);
    }
  }
};
