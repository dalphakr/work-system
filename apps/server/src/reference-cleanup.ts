import { setTimeout as sleep } from "node:timers/promises";

export function startReferenceCleanup(
  next: () => Promise<"done" | "retry" | "empty">,
) {
  const abort = new AbortController();
  async function drain() {
    let failed = false;
    while (!abort.signal.aborted) {
      try {
        const result = await next();
        failed = false;
        // retry commits a future retry_at. Other due rows can run immediately.
        if (result !== "empty") continue;
      } catch {
        if (!failed)
          console.error(
            "Anchor cleanup failed. Check the maintenance role and database connection.",
          );
        failed = true;
      }
      try {
        await sleep(5000, undefined, { signal: abort.signal, ref: false });
      } catch (error) {
        if (!abort.signal.aborted) throw error;
      }
    }
  }
  const running = drain();
  return async () => {
    abort.abort();
    await running;
  };
}
