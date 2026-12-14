import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { settingsCommands } from "@work-system/protocol/account-settings";
import type { ScreenProps } from "../../feature";
import { meKey } from "../../navigation-settings";
import { commands } from "./api";

export type DiffView = "unified" | "split";
type Me = ReturnType<typeof commands.getSession.output.parse>;

export function useDiffView({
  session,
  command,
}: Pick<ScreenProps, "session" | "command">) {
  const client = useQueryClient();
  const queryKey = meKey(session);
  const mutationKey = [...queryKey, "diff-view"];
  const me = useQuery({
    queryKey,
    queryFn: ({ signal }) => command(commands.getSession, {}, signal),
  });
  const saving = useIsMutating({ mutationKey, exact: true }) > 0;
  const change = useMutation({
    mutationKey,
    mutationFn: (diffView: DiffView) =>
      command(settingsCommands.preferences, { diffView }),
    onSuccess: async ({ diffView }) => {
      await client.cancelQueries({ queryKey, exact: true });
      client.setQueryData<Me>(
        queryKey,
        (previous) =>
          previous && {
            ...previous,
            preferences: { ...previous.preferences, diffView },
          },
      );
      await client.invalidateQueries({ queryKey, exact: true });
    },
  });
  const view = me.data?.preferences.diffView ?? "unified";
  function setView(next: DiffView) {
    if (
      !me.data ||
      next === view ||
      client.isMutating({ mutationKey, exact: true })
    )
      return;
    change.mutate(next);
  }
  return {
    view,
    setView,
    disabled: !me.data || saving,
    error: change.error ?? me.error,
  };
}
