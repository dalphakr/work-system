import {
  workspaceFileChange,
  workspaceFileEvent,
} from "../../workspace-events.ts";
import type { PluginView } from "./gateway";
import type { PluginTarget } from "./location";
import type { viewAccess } from "./view-access";

/** Keep the open release and grant. Only its unpinned default-branch file follows a push. */
export function remoteFileUpdates(
  target: PluginTarget,
  context: PluginView["hostContext"],
  access: Pick<ReturnType<typeof viewAccess>, "get" | "subscribe">,
  events: EventTarget,
  lifetime: AbortSignal,
  notify: (uri: string) => void,
) {
  const file = context.file;
  if (
    target.entrypoint !== "file" ||
    target.fileSource === "local" ||
    target.ref ||
    !file ||
    !("projectId" in file) ||
    file.ref ||
    target.projectId !== file.projectId ||
    target.filePath !== file.path
  )
    return;
  let revision = new AbortController();
  let initialized = false,
    pending = false;
  const rotate = () => {
    revision.abort();
    revision = new AbortController();
  };
  function flush() {
    if (
      pending &&
      initialized &&
      !lifetime.aborted &&
      access.get().state === "active"
    ) {
      pending = false;
      notify(fileUri);
    }
  }
  const fileUri = file.resourceUri;
  events.addEventListener(
    workspaceFileEvent,
    (event) => {
      if (!(event instanceof CustomEvent)) return;
      const change = workspaceFileChange.safeParse(event.detail).data;
      if (
        change?.type !== "file.treeChanged" ||
        change.workspaceId !== context.workspace.id ||
        change.memberId !== context.member.id ||
        change.payload.projectId !== file.projectId ||
        !change.payload.paths.includes(file.path)
      )
        return;
      rotate();
      pending = true;
      flush();
    },
    { signal: lifetime },
  );
  const unsubscribe = access.subscribe(() => {
    rotate();
    if (access.get().state === "revoked") pending = false;
    flush();
  });
  lifetime.addEventListener(
    "abort",
    () => {
      unsubscribe();
      revision.abort();
    },
    { once: true },
  );
  return {
    start() {
      initialized = true;
      flush();
    },
    signalFor(uri: string) {
      return uri === fileUri ? revision.signal : lifetime;
    },
  };
}
