// 07 CF-25: a committed SQLite transaction is on disk at once. Frames of the
// same custom file learn about a transaction that another frame or a plugin
// server committed through this window-wide list.
type Listener = { rootUri: string; self: string; notify: () => void };
const listeners = new Set<Listener>();

export function announceSqliteChange(rootUri: string, from: string | null) {
  for (const listener of listeners)
    if (listener.rootUri === rootUri && listener.self !== from)
      listener.notify();
}

export function onSqliteChange(
  rootUri: string,
  self: string,
  notify: () => void,
  signal: AbortSignal,
) {
  const listener = { rootUri, self, notify };
  listeners.add(listener);
  signal.addEventListener("abort", () => listeners.delete(listener), {
    once: true,
  });
}
