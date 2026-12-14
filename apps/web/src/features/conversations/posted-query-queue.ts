import { CommandError } from "../../api.ts";

// Named queries and dropdowns share the server's two document/SQL read slots.
const waiting = new Set<() => void>();
let active = 0;

export async function readPostedQuery<T>(
  signal: AbortSignal,
  read: () => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  if (active < 2) {
    active++;
  } else {
    await new Promise<void>((resolve, reject) => {
      function start() {
        signal.removeEventListener("abort", cancel);
        resolve();
      }
      function cancel() {
        waiting.delete(start);
        reject(signal.reason);
      }
      waiting.add(start);
      signal.addEventListener("abort", cancel, { once: true });
    });
  }
  try {
    signal.throwIfAborted();
    return await read();
  } finally {
    const [next] = waiting;
    if (next) {
      waiting.delete(next);
      next();
    } else active--;
  }
}

export async function readUpdatedPostedQuery<T>(
  signal: AbortSignal,
  read: () => Promise<T>,
): Promise<T> {
  // Separate windows can receive the same update while the server is busy.
  // Release the client slot between attempts so other reads can finish.
  for (let delay = 1000; ; delay *= 2) {
    try {
      return await readPostedQuery(signal, read);
    } catch (error) {
      if (
        delay > 2000 ||
        !(error instanceof CommandError) ||
        error.status !== 409 ||
        error.code !== "conflict" ||
        error.message !== "Database is busy. Try again."
      )
        throw error;
    }
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", cancel);
        resolve();
      }, delay);
      function cancel() {
        clearTimeout(timer);
        reject(signal.reason);
      }
      signal.addEventListener("abort", cancel, { once: true });
    });
  }
}
