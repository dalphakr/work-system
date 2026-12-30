import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type ConversationChannel,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import { projectCommands } from "@work-system/protocol/projects";
import {
  ConversationNotifications,
  conversationSummary,
  type NotificationConversation,
  type NotificationLevel,
  useConversationPage,
} from "@work-system/ui/screens/notifications/conversation-notifications";
import {
  type BannerSetting,
  NotificationSettings,
} from "@work-system/ui/screens/notifications/notification-settings";
import { useState } from "react";
import type { ScreenProps } from "../../feature";
import { useTabletPush } from "../../ipad/push-status";
import { useNotificationPreferences } from "../../notification-preferences";
import { key, useChannels } from "../conversations/data";
import { projectKey } from "../projects/data";
import { accountKey } from "./api";
import { useBannerPermission } from "./banner-permission";
import { ReadFailure, retryingRead } from "./fields";

type Access = Pick<ScreenProps, "session" | "command">;

function useBanner({ session, command }: Access) {
  const client = useQueryClient();
  const queryKey = [...accountKey(session), "conversation-prefs"];
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => command(c.preferences, {}, signal),
  });
  const mutationKey = [...queryKey, "set-banner"];
  const change = useMutation({
    mutationKey,
    mutationFn: (banner: BannerSetting) => command(c.setBanner, { banner }),
    onSuccess: (_, banner) => {
      client.setQueryData<NonNullable<typeof query.data>>(
        queryKey,
        (current) => current && { ...current, banner },
      );
    },
    onSettled: () => client.invalidateQueries({ queryKey }),
  });
  function save(banner: BannerSetting) {
    if (client.isMutating({ mutationKey, exact: true })) return;
    if (banner !== query.data?.banner || change.isError) change.mutate(banner);
  }
  return { query, change, save };
}

// Preserve the Home menu order: workspace first, then projects in sidebar
// order, with the main channel first in each folder. dm.list is already sorted.
export function notificationConversations(
  channels: ConversationChannel[],
  direct: ConversationChannel[],
  projects: { id: string; name: string }[],
): NotificationConversation[] {
  const projectById = new Map(
    projects.map((project, index) => [project.id, { ...project, index }]),
  );
  const rank = (room: ConversationChannel) =>
    room.projectId
      ? (projectById.get(room.projectId)?.index ?? projects.length)
      : -1;
  const main = (room: ConversationChannel) =>
    room.type === "project" &&
    (room.isMain ?? (!room.folderPath && room.isDefault));
  const joined = channels.filter(
    (room) =>
      room.joined &&
      !room.archived &&
      (room.type === "workspace" || room.type === "project"),
  );
  joined.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.projectId === b.projectId && a.folderPath === b.folderPath
        ? Number(main(b)) - Number(main(a))
        : 0),
  );
  const rows: NotificationConversation[] = joined.map((room) => ({
    id: room.id,
    level: room.notificationLevel,
    name: room.name,
    kind: "channel",
    project: room.projectId
      ? projectById.get(room.projectId)?.name
      : "Workspace",
  }));
  for (const room of direct) {
    if (
      !room.joined ||
      room.archived ||
      (room.type !== "dm" && room.type !== "group_dm")
    )
      continue;
    rows.push({
      id: room.id,
      name: room.name,
      kind: room.type === "dm" ? "dm" : "group",
      level: room.notificationLevel === "muted" ? "muted" : "all",
    });
  }
  return rows;
}

export function useConversationLevels(p: Access, active: boolean) {
  const client = useQueryClient();
  const scope = key(p);
  const channels = useChannels(p);
  const direct = useQuery({
    queryKey: [...scope, "dm"],
    queryFn: ({ signal }) => p.command(c.listDirect, {}, signal),
  });
  const needProjects =
    active &&
    channels.data?.some(
      (room) => room.type === "project" && room.joined && !room.archived,
    );
  const projects = useQuery({
    queryKey: [...projectKey(p), projectCommands.list.name, {}],
    queryFn: ({ signal }) => p.command(projectCommands.list, {}, signal),
    enabled: !!needProjects,
  });
  const mutationKey = [...scope, "set-notification-level"];
  const [failed, setFailed] = useState<
    Record<string, NotificationLevel | undefined>
  >({});
  const pending = useMutationState({
    filters: { mutationKey, status: "pending", exact: true },
    select: ({ state }) => c.setLevel.input.safeParse(state.variables).data,
  });
  const change = useMutation({
    mutationKey,
    mutationFn: (input: { channelId: string; level: NotificationLevel }) =>
      p.command(c.setLevel, input),
    onMutate: ({ channelId }) => {
      setFailed((old) => ({ ...old, [channelId]: undefined }));
    },
    onError: (_, { channelId, level }) => {
      setFailed((old) => ({ ...old, [channelId]: level }));
    },
    onSuccess: (_, { channelId, level }) => {
      // The server acknowledges the write without returning a channel. Update
      // mounted and cached menus and headers even if the event is delayed.
      for (const source of ["channels", "dm"]) {
        client.setQueryData<ConversationChannel[]>([...scope, source], (rows) =>
          rows?.map((room) =>
            room.id === channelId
              ? { ...room, notificationLevel: level }
              : room,
          ),
        );
      }
      client.setQueryData<ConversationChannel>(
        [...scope, "channel", channelId],
        (room) => room && { ...room, notificationLevel: level },
      );
    },
    onSettled: () => client.invalidateQueries({ queryKey: scope }),
  });
  function save(channelId: string, level: NotificationLevel) {
    if (
      !client.isMutating({
        mutationKey,
        exact: true,
        predicate: ({ state }) =>
          c.setLevel.input.safeParse(state.variables).data?.channelId ===
          channelId,
      })
    )
      change.mutate({ channelId, level });
  }

  const rows = notificationConversations(
    channels.data ?? [],
    direct.data ?? [],
    projects.data?.projects ?? [],
  );
  for (const row of rows) {
    const attempt = pending.find((item) => item?.channelId === row.id);
    if (attempt) {
      row.saving = true;
      row.level = attempt.level;
    } else if (failed[row.id] !== row.level) {
      row.failed = failed[row.id];
    }
  }
  const reads = [channels, direct, ...(needProjects ? [projects] : [])];
  return {
    rows,
    save,
    error: reads.find((read) => read.error || retryingRead(read)),
    loading: reads.some((read) => read.isPending),
  };
}

export function Notifications(p: Access) {
  const { session } = p;
  const page = useConversationPage();
  const { query, change, save } = useBanner(p);
  const levels = useConversationLevels(p, !!page.active);
  const permission = useBannerPermission();
  const push = useTabletPush(session.member.id);
  const preferences = useNotificationPreferences(session);
  const loading = <p role="status">Loading notifications…</p>;
  if (page.active) {
    if (levels.error) return <ReadFailure query={levels.error} />;
    if (levels.loading) return loading;
    return (
      <ConversationNotifications
        conversations={levels.rows}
        onLevelChange={levels.save}
      />
    );
  }
  if (!query.data)
    return query.error || retryingRead(query) ? (
      <ReadFailure query={query} />
    ) : (
      loading
    );
  return (
    <>
      {query.error && <ReadFailure query={query} />}
      <NotificationSettings
        value={change.isPending ? change.variables : query.data.banner}
        saveState={
          change.isPending
            ? { state: "saving" }
            : change.isError && change.variables !== query.data.banner
              ? { state: "error", attemptedValue: change.variables }
              : undefined
        }
        onValueChange={save}
        conversations={{
          ...page,
          summary: levels.loading
            ? "Loading notifications…"
            : levels.error
              ? null
              : conversationSummary(levels.rows),
        }}
        device={{
          workspace: session.workspace.name,
          account: session.member.name,
          ...permission,
          push,
          ...preferences,
        }}
      />
    </>
  );
}
