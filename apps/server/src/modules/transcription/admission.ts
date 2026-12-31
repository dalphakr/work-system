import { CommandError } from "../../registry.ts";

// Bound both active calls and retained prompts per registration. Waiters
// never hold a database connection. Subscription and local provider limits
// still apply inside this outer bound.
const activeLimit = 10;
const waitingLimit = 20;
type Group = { active: number; waiting: Set<() => void> };
const groups = new Map<string, Group>();

function busy() {
  return new CommandError(
    "model_busy",
    "This model is processing other recordings. Try again shortly.",
    409,
  );
}

export async function withRecordingSlot<T>(
  id: string,
  run: () => Promise<T>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const group: Group = groups.get(id) ?? { active: 0, waiting: new Set() };
  groups.set(id, group);
  if (group.active < activeLimit) group.active++;
  else {
    if (group.waiting.size >= waitingLimit) throw busy();
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        group.waiting.delete(admit);
      };
      const admit = () => {
        cleanup();
        resolve();
      };
      const cancel = () => {
        cleanup();
        reject(signal?.reason);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(busy());
      }, 30_000);
      group.waiting.add(admit);
      signal?.addEventListener("abort", cancel, { once: true });
    });
  }
  try {
    signal?.throwIfAborted();
    return await run();
  } finally {
    const next = group.waiting.values().next().value;
    if (next) next();
    else if (--group.active === 0) groups.delete(id);
  }
}
