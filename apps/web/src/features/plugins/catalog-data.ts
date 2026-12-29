import { useQuery, useQueryClient } from "@tanstack/react-query";
import { pluginCommands } from "@work-system/protocol/plugins";
import { useEffect } from "react";
import { callCommand } from "../../api";
import type { Session } from "../../feature";
import { isIPad } from "../../ipad/platform.ts";
import { hasLocalRuntime } from "../local/client";
import { catalog, type Source } from "./gateway";
export const catalogKey = (session: Session) =>
  ["plugins", session.workspace.id, session.member.id] as const;
export function useServerPluginsCapability(session: Session, enabled = true) {
  return useQuery({
    queryKey: [...catalogKey(session), "server-plugins-capability"],
    queryFn: ({ signal }) =>
      callCommand(pluginCommands.list, {}, signal).then(
        (result) => result.serverPlugins ?? { available: true, reason: null },
      ),
    staleTime: 30_000,
    enabled,
  });
}
// The local runtime answers unchanged Dev plugins from its last access check.
// A page load, a reconnect or an access event makes the next read recheck.
let recheckDev = true;
const devAccessEvents = [
  "work-system:plugin-access-changed",
  "work-system:reconnected",
];
async function readDevCatalog(signal: AbortSignal) {
  const recheck = recheckDev;
  recheckDev = false;
  try {
    return await catalog("dev", signal, recheck);
  } catch (error) {
    if (recheck) recheckDev = true;
    throw error;
  }
}
export function useInstalledCatalog(session: Session, enabled = true) {
  return useQuery({
    queryKey: [...catalogKey(session), "installed"],
    queryFn: ({ signal }) => catalog("installed", signal),
    staleTime: 5000,
    enabled,
  });
}
export function useCatalog(session: Session) {
  const key = catalogKey(session);
  const client = useQueryClient();
  const installed = useInstalledCatalog(session);
  const development = useQuery({
    queryKey: [...key, "dev"],
    queryFn: ({ signal }) => readDevCatalog(signal),
    enabled: !isIPad() && hasLocalRuntime(),
    // A Dev Global reopens when this list reports a new release. The local
    // runtime rebuilds it within about 0.1 s of a file change, so this poll is
    // most of the time between an edit and the new screen (07 3.5: 2 s).
    refetchInterval: 500,
  });
  const { workspace, member } = session;
  useEffect(() => {
    function changed() {
      recheckDev = true;
      void client.invalidateQueries({
        queryKey: ["plugins", workspace.id, member.id, "dev"],
      });
    }
    for (const name of devAccessEvents) window.addEventListener(name, changed);
    return () => {
      for (const name of devAccessEvents)
        window.removeEventListener(name, changed);
    };
  }, [client, workspace.id, member.id]);
  return {
    installed,
    development,
    rows: [
      ...(isIPad() ? [] : (development.data ?? [])).map((item) => ({
        item,
        source: "dev" as const,
      })),
      ...(installed.data ?? []).map((item) => ({
        item,
        source: "installed" as const,
      })),
    ],
  };
}
export function PluginEvents({ session }: { session: Session }) {
  const client = useQueryClient();
  const { workspace, member } = session;
  useEffect(() => {
    function changed(e: Event) {
      if (
        e instanceof CustomEvent &&
        e.detail?.workspaceId === workspace.id &&
        e.detail?.memberId === member.id
      )
        void client.invalidateQueries({
          queryKey: ["plugins", workspace.id, member.id],
        });
    }
    window.addEventListener("work-system:plugin-changed", changed);
    return () =>
      window.removeEventListener("work-system:plugin-changed", changed);
  }, [client, workspace.id, member.id]);
  return null;
}
export function pluginKey(source: Source, id: string) {
  return JSON.stringify([source, id]);
}
