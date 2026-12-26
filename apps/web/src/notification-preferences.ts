import { useMemo, useSyncExternalStore } from "react";
import { z } from "zod";
import type { Session } from "./feature";
import { workspaceOrigin } from "./registered-workspaces";
import { layoutKey, readStorageJson, writeStorage } from "./storage";

const clock = z.string().regex(/^([01]\d|2[0-3]):(00|30)$/);
const fields = z.strictObject({
  pauseUntil: z.number().int().nonnegative().max(8_640_000_000_000_000),
  quietHours: z.boolean(),
  quietStart: clock,
  quietEnd: clock,
  previews: z.boolean(),
  sound: z.boolean(),
  dockBadge: z.boolean(),
});
export type DeviceNotificationPreferences = z.output<typeof fields>;

export function browserSupportsNotificationSound() {
  try {
    return (
      typeof Notification !== "undefined" &&
      !!Notification.prototype &&
      "silent" in Notification.prototype
    );
  } catch {
    // A browser policy may block access to the API itself.
    return false;
  }
}

// Compare the wall clock on every delivery. Local days can skip or repeat
// an hour, and a sleeping device may have changed time zones.
export function bannersPaused(
  settings: DeviceNotificationPreferences,
  now = new Date(),
) {
  if (settings.pauseUntil > now.getTime()) return true;
  if (!settings.quietHours) return false;
  const { quietStart: start, quietEnd: end } = settings;
  const local = `${String(now.getHours()).padStart(2, "0")}:${String(
    now.getMinutes(),
  ).padStart(2, "0")}`;
  return start < end
    ? start <= local && local < end
    : start > end && (start <= local || local < end);
}

const changed = "work-system:device-notifications-changed";
const storedFields = z.record(z.string(), z.unknown());

function decode(raw: string | null) {
  let data: unknown;
  try {
    data = JSON.parse(raw ?? "null");
  } catch {
    // A malformed record has no usable settings.
  }
  const record: Record<string, unknown> =
    storedFields.safeParse(data).data ?? {};
  // Recover each field independently so a damaged time cannot reveal previews.
  const { pauseUntil, quietHours, previews, sound, dockBadge } = fields.shape;
  const start = clock.safeParse(record.quietStart).data ?? "22:00";
  const end = clock.safeParse(record.quietEnd).data ?? "08:00";
  const until = pauseUntil.safeParse(record.pauseUntil).data ?? 0;
  const savedSound = sound.safeParse(record.sound).data;
  const preferences: DeviceNotificationPreferences = {
    pauseUntil: until > Date.now() ? until : 0,
    quietHours: quietHours.safeParse(record.quietHours).data ?? false,
    quietStart: start === end ? "22:00" : start,
    quietEnd: start === end ? "08:00" : end,
    previews: previews.safeParse(record.previews).data ?? true,
    sound:
      savedSound ??
      (!window.workSystemNotifications && browserSupportsNotificationSound()),
    dockBadge: dockBadge.safeParse(record.dockBadge).data ?? true,
  };
  return {
    preferences,
    savedSound,
    expired: until > 0 && !preferences.pauseUntil,
  };
}

export function notificationPreferences(
  origin: string,
  workspaceId: string,
  memberId: string,
) {
  const key = `work-system:notifications:v1:${origin}:${JSON.stringify([workspaceId, memberId])}`;
  function read() {
    try {
      return window.localStorage.getItem(key);
    } catch {
      // If storage becomes inaccessible, keep the last known privacy choice.
      return undefined;
    }
  }
  let raw = read() ?? null;
  let restored = false;
  if (raw === null && window.workSystemNotifications) {
    const shell = readStorageJson(layoutKey(workspaceId, memberId));
    const saved = z
      .object({
        deviceNotifications: z.object({
          origin: z.string(),
          value: z.string(),
        }),
      })
      .safeParse(shell).data?.deviceNotifications;
    if (saved?.origin === origin) {
      raw = saved.value;
      restored = true;
    }
  }
  let current = decode(raw);

  function refresh() {
    const next = read();
    if (next !== undefined && !(restored && next === null) && next !== raw) {
      restored = false;
      raw = next;
      current = decode(raw);
    } else if (
      current.preferences.pauseUntil &&
      current.preferences.pauseUntil <= Date.now()
    ) {
      current = decode(raw);
    }
  }

  function subscribe(listener: () => void) {
    let timer: number | undefined;
    let observed = current;
    function sync() {
      refresh();
      // Clear an expired pause even after sleep. Never overwrite a newer
      // choice from another window or depend on storage being writable.
      if (current.expired && raw !== null && read() === raw) {
        const value = JSON.stringify({
          ...current.preferences,
          sound: current.savedSound,
        });
        if (writeStorage(key, value)) {
          raw = value;
          current = decode(value);
        }
      }
      if (observed !== current) {
        observed = current;
        listener();
      }
      window.clearTimeout(timer);
      const remaining = current.preferences.pauseUntil - Date.now();
      if (remaining > 0)
        timer = window.setTimeout(sync, Math.min(remaining, 60_000));
    }
    function storage(event: StorageEvent) {
      if (event.key === key || event.key === null) sync();
    }
    if (restored && raw !== null && read() === null)
      restored = !writeStorage(key, raw);
    window.addEventListener(changed, sync);
    window.addEventListener("storage", storage);
    window.addEventListener("focus", sync);
    window.addEventListener("pageshow", sync);
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(changed, sync);
      window.removeEventListener("storage", storage);
      window.removeEventListener("focus", sync);
      window.removeEventListener("pageshow", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }

  function update(patch: Partial<DeviceNotificationPreferences>) {
    // Merge against storage, including changes from another window whose
    // storage event has not been processed in this one yet.
    const latest = read();
    if (latest === undefined) return false;
    const before = decode(latest ?? (restored ? raw : null));
    const parsed = fields.safeParse({ ...before.preferences, ...patch });
    if (!parsed.success || parsed.data.quietStart === parsed.data.quietEnd)
      return false;
    const value = {
      ...parsed.data,
      // Omit sound until the user makes a choice. On the web this leaves
      // the browser's existing OS default in control.
      sound: patch.sound ?? before.savedSound,
    };
    if (!writeStorage(key, JSON.stringify(value))) return false;
    refresh();
    window.dispatchEvent(new Event(changed));
    return true;
  }

  return {
    subscribe,
    update,
    getSnapshot: () => current.preferences,
    read() {
      refresh();
      return current;
    },
  };
}

export function useNotificationPreferences(session: Session) {
  const origin = workspaceOrigin();
  const workspaceId = session.workspace.id;
  const memberId = session.member.id;
  const store = useMemo(
    () => notificationPreferences(origin, workspaceId, memberId),
    [origin, workspaceId, memberId],
  );
  const preferences = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  return { preferences, update: store.update };
}
