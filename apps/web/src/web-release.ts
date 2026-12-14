import { queryOptions } from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import { callCommand } from "./api";
import { workspaceOrigin } from "./registered-workspaces";

export const loadedWebRelease = {
  version: import.meta.env.VITE_WORK_SYSTEM_RELEASE_VERSION,
  build: import.meta.env.VITE_WORK_SYSTEM_RELEASE_BUILD,
} satisfies { version: string; build: string };

export function serverInfoQuery() {
  return queryOptions({
    queryKey: ["server", workspaceOrigin(), "info"],
    queryFn: ({ signal }) => callCommand(accountCommands.getInfo, {}, signal),
    staleTime: Infinity,
  });
}

export function reloadWeb() {
  window.dispatchEvent(new Event("work-system:save-layout"));
  window.location.reload();
}
