import type { Workspace } from "./api";

type Queue = { active: number; waiting: Set<() => void> };

// Each workspace gets its own FIFO. Waiting reads hold no response data and are
// removed immediately on navigation or sign-out, even while the server is busy.
export function readSlots(limit: number) {
  const queues = new WeakMap<Workspace, Queue>();

  return async function run<T>(
    api: Workspace,
    signal: AbortSignal,
    read: () => Promise<T>,
  ): Promise<T> {
    const lifetime = api.lifetime.signal;
    signal.throwIfAborted();
    lifetime.throwIfAborted();
    const queue = queues.get(api) ?? {
      active: 0,
      waiting: new Set<() => void>(),
    };
    queues.set(api, queue);
    if (queue.active < limit) queue.active++;
    else
      await new Promise<void>((resolve, reject) => {
        function remove() {
          queue.waiting.delete(start);
          signal.removeEventListener("abort", cancel);
          lifetime.removeEventListener("abort", cancel);
        }
        function cancel() {
          remove();
          reject(signal.reason ?? lifetime.reason);
        }
        function start() {
          remove();
          resolve();
        }
        queue.waiting.add(start);
        signal.addEventListener("abort", cancel, { once: true });
        lifetime.addEventListener("abort", cancel, { once: true });
      });
    try {
      signal.throwIfAborted();
      lifetime.throwIfAborted();
      const result = await read();
      signal.throwIfAborted();
      lifetime.throwIfAborted();
      return result;
    } finally {
      const [next] = queue.waiting;
      if (next) next();
      else queue.active--;
    }
  };
}
