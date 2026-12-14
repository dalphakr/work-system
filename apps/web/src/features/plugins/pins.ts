import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import { settingsCommands } from "@work-system/protocol/account-settings";
import { z } from "zod";
import { callCommand, requestCommand, requestCommandOutput } from "../../api";
import type { Session } from "../../feature";
import { meKey } from "../../navigation-settings";

const pinList = z.array(z.uuid());
const empty: string[] = [];
export function usePluginPins(session: Session) {
  const client = useQueryClient(),
    queryKey = meKey(session);
  const me = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      callCommand(accountCommands.getSession, {}, signal),
    staleTime: 5000,
  });
  const pins =
    z.object({ pinnedPlugins: pinList }).safeParse(me.data?.preferences).data
      ?.pinnedPlugins ?? empty;
  const save = useMutation({
    scope: { id: JSON.stringify([...queryKey, "plugin-pins"]) },
    mutationFn: async (change: (current: string[]) => string[]) => {
      // Read at execution time, so queued pin/reorder actions preserve one another.
      const fresh = await requestCommandOutput(
        z.object({ preferences: z.object({ pinnedPlugins: pinList }) }),
        accountCommands.getSession.name,
      );
      await requestCommand(settingsCommands.preferences.name, {
        pinnedPlugins: change(fresh.preferences.pinnedPlugins),
      });
    },
    onSuccess: () => client.invalidateQueries({ queryKey }),
  });
  return {
    pins,
    error: save.error,
    set: (id: string, pinned: boolean) =>
      save.mutate((current) =>
        pinned
          ? [...new Set([...current, id])]
          : current.filter((value) => value !== id),
      ),
    reorder: (ids: string[]) =>
      save.mutate((current) => [
        ...ids.filter((id) => current.includes(id)),
        ...current.filter((id) => !ids.includes(id)),
      ]),
  };
}
