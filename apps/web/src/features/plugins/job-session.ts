// A job can outlive its tab, never its signed-in workspace.
let session:
  | { workspace: string; member: string; signal: AbortSignal }
  | undefined;
export function bindJobSession(workspace: string, member: string) {
  const active = new AbortController();
  const item = { workspace, member, signal: active.signal };
  session = item;
  const leave = () => active.abort();
  window.addEventListener("pagehide", leave, {
    once: true,
    signal: item.signal,
  });
  return () => {
    leave();
    if (session === item) session = undefined;
  };
}
export function jobSession(workspace: string, member: string) {
  if (!session || session.workspace !== workspace || session.member !== member)
    throw Error("Open this workspace to run the job.");
  session.signal.throwIfAborted();
  return session.signal;
}
