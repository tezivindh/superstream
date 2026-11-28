// New-episode reminders (Android): one local notification per saved show at
// 18:00 on the day its next episode airs. Rebuilt after every release check,
// so removed shows / changed dates don't leave stale reminders behind.
import { isAndroid } from "../platform";

const BASE_ID = 700000; // our notification id range
const idFor = (tvId) => BASE_ID + (Number(tvId) % 100000);

/**
 * @param {object} cache   episodeReleaseCache {[tvId]: {nextEpDate, nextEp?}}
 * @param {Array}  shows   saved TV shows [{id, title|name}]
 */
export async function scheduleEpisodeReminders(cache, shows) {
  if (!isAndroid) return;
  try {
    const { LocalNotifications } = await import("@capacitor/local-notifications");
    const perm = await LocalNotifications.checkPermissions();
    if (perm.display !== "granted") return;

    // clear our previous reminders
    const pending = await LocalNotifications.getPending();
    const ours = pending.notifications.filter((n) => n.id >= BASE_ID && n.id < BASE_ID + 100000);
    if (ours.length) await LocalNotifications.cancel({ notifications: ours.map((n) => ({ id: n.id })) });

    const now = Date.now();
    const notifications = [];
    for (const show of shows) {
      const entry = cache?.[show.id];
      if (!entry?.nextEpDate) continue;
      const [y, m, d] = entry.nextEpDate.split("-").map(Number);
      const at = new Date(y, m - 1, d, 18, 0, 0);
      if (at.getTime() <= now) continue;
      const title = show.title || show.name || "New episode";
      const ep = entry.nextEp ? ` S${entry.nextEp.s}:E${entry.nextEp.e}` : "";
      notifications.push({
        id: idFor(show.id),
        title: `New episode of ${title}`,
        body: `${title}${ep} is out today. Tap to watch.`,
        schedule: { at, allowWhileIdle: true },
        extra: { tvId: show.id, title },
      });
    }
    if (notifications.length) await LocalNotifications.schedule({ notifications });
  } catch {
    // reminders are best effort
  }
}

/** Tap on a reminder -> open the show. Returns an unsubscribe function. */
export function onReminderTap(open) {
  if (!isAndroid) return () => {};
  let handle = null;
  import("@capacitor/local-notifications").then(({ LocalNotifications }) => {
    handle = LocalNotifications.addListener("localNotificationActionPerformed", (ev) => {
      const extra = ev?.notification?.extra;
      if (extra?.tvId) open({ id: extra.tvId, media_type: "tv", name: extra.title, title: extra.title });
    });
  });
  return () => Promise.resolve(handle).then((h) => h?.remove?.());
}
