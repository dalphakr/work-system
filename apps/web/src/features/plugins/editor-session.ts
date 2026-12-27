import type { QueryClient } from "@tanstack/react-query";
import { workspaceOrigin } from "../../registered-workspaces.ts";
import type { PluginItem } from "./gateway.ts";

export type EditorSession = {
  client: QueryClient;
  origin: string;
  workspace: string;
  member: string;
  signal: AbortSignal;
};

let active: (EditorSession & { expire: () => void }) | undefined;

export function editorSession(member?: string) {
  if (!active) return;
  if (
    active.origin !== workspaceOrigin() ||
    (member && member !== active.member)
  )
    throw new Error("The active workspace changed.");
  return active;
}

export function bindEditorSession(
  client: QueryClient,
  workspace: string,
  member: string,
) {
  active?.expire();
  const controller = new AbortController();
  const signal = controller.signal;
  const current = {
    client,
    workspace,
    member,
    origin: workspaceOrigin(),
    signal,
    expire() {
      if (active === current) active = undefined;
      controller.abort();
    },
  };
  active = current;
  const { expire } = current;
  window.addEventListener("work-system:unauthenticated", expire, { signal });
  window.addEventListener(
    "work-system:reconnected",
    () => refreshHandlers(client, workspace, member),
    { signal },
  );
  return expire;
}

// A default change can arrive while the first request is in flight. Query
// invalidation alone would let that first response mark the old choice fresh.
export function refreshHandlers(
  client: QueryClient,
  workspace: string,
  member: string,
  catalogWillRefresh = false,
) {
  for (const kind of [
    "project-file-types",
    "file-handler",
    "installed",
    "dev",
  ]) {
    const filter = { queryKey: ["plugins", workspace, member, kind] };
    void client.cancelQueries(filter);
    if (!catalogWillRefresh) void client.invalidateQueries(filter);
  }
}

export function recentCatalog(
  session: EditorSession,
  kind: "installed" | "dev",
) {
  const state = session.client.getQueryState<PluginItem[]>([
    "plugins",
    session.workspace,
    session.member,
    kind,
  ]);
  if (
    state?.status === "success" &&
    !state.isInvalidated &&
    Date.now() - state.dataUpdatedAt < (kind === "dev" ? 500 : 30_000)
  )
    return state.data;
}
