import { CommandError, serverUnreachable } from "../../api.ts";
import { isIPad } from "../../ipad/platform.ts";

// A new iPad document can lose a read while WebKit retires the previous
// connection. A refusal, a server error or an offline device is definitive.
export function interruptedTabletRead(error: unknown) {
  return (
    isIPad() &&
    error instanceof CommandError &&
    serverUnreachable(error) &&
    (error.status === 0 || error.status === 503) &&
    navigator.onLine
  );
}

// The history check and the mounted screen read the same workspace catalog.
// Keep the replay inside the original request lifetime. Never reissue an
// edit or query a connected database through this path.
export async function readWorkspaceCatalog<T>(
  signal: AbortSignal,
  read: () => Promise<T>,
) {
  try {
    return await read();
  } catch (error) {
    if (!interruptedTabletRead(error)) throw error;
    signal.throwIfAborted();
    return read();
  }
}
