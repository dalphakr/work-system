// The tool calls each view waits on. A plugin asks for input only during one (07 PB-09).
const calls = new Map<string, number>();
const listeners = new Set<() => void>();
function changed() {
  for (const listener of listeners) listener();
}
export function subscribeToolCalls(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function callingTool(viewId: string) {
  return calls.has(viewId);
}
export async function duringToolCall<T>(
  viewId: string,
  call: () => Promise<T>,
) {
  calls.set(viewId, (calls.get(viewId) ?? 0) + 1);
  changed();
  try {
    return await call();
  } finally {
    const left = (calls.get(viewId) ?? 1) - 1;
    if (left) calls.set(viewId, left);
    else calls.delete(viewId);
    changed();
  }
}
