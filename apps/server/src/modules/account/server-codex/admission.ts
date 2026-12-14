// The queue is scoped to a registered AI Model, including all its model choices.
type Waiter = { start(): void };
type Group = { active: number; waiting: Waiter[] };
const groups = new Map<string, Group>();

export async function withModelSlot<T>(
  id: string,
  signal: AbortSignal | undefined,
  run: () => Promise<T>,
) {
  signal?.throwIfAborted();
  const configured = Number(
    process.env.WORK_SYSTEM_SERVER_CODEX_CONCURRENCY ?? 2,
  );
  const limit =
    Number.isSafeInteger(configured) && configured > 0 ? configured : 2;
  const group: Group = groups.get(id) ?? { active: 0, waiting: [] };
  groups.set(id, group);
  if (group.active < limit) group.active++;
  else
    await new Promise<void>((resolve, reject) => {
      const waiter = {
        start() {
          signal?.removeEventListener("abort", cancel);
          resolve();
        },
      };
      const cancel = () => {
        group.waiting.splice(group.waiting.indexOf(waiter), 1);
        reject(signal?.reason);
      };
      group.waiting.push(waiter);
      signal?.addEventListener("abort", cancel, { once: true });
    });
  try {
    signal?.throwIfAborted();
    return await run();
  } finally {
    const next = group.waiting.shift();
    if (next) next.start();
    else if (--group.active === 0) groups.delete(id);
  }
}
