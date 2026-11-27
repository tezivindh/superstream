// One-time move of settings/library/history saved under the app's previous
// key prefix ("streambert_") to "superstream_". Runs before anything else
// reads localStorage (imported first in main.jsx). Old keys are left in place.
const OLD = "streambert_";
const NEW = "superstream_";
const DONE = NEW + "keysMigrated";

try {
  if (!localStorage.getItem(DONE)) {
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(OLD)) keys.push(k);
    }
    for (const k of keys) {
      const nk = NEW + k.slice(OLD.length);
      if (localStorage.getItem(nk) === null) {
        localStorage.setItem(nk, localStorage.getItem(k));
      }
    }
    localStorage.setItem(DONE, "1");
  }
} catch {
  // storage unavailable: nothing to migrate
}
