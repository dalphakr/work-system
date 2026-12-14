import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  type ConversationChannel,
  conversationCommands,
} from "@work-system/protocol/conversations";
import {
  HomeMenu,
  type HomeMenuChannel,
  type HomeMenuLocation,
  type HomeMenuProps,
} from "@work-system/ui/shell/home-menu";
import type { OpenMenuTarget } from "@work-system/ui/shell/open-menu-items";
import type { ComponentType, ReactNode } from "react";
import { copyText } from "./clipboard";
import type { ScreenLocation, SidebarProps } from "./feature";
import {
  key,
  useChannels,
  useConversationEvents,
} from "./features/conversations/data";
import { locationUrl } from "./location-link";

type ProjectBindings = Pick<
  HomeMenuProps,
  | "projects"
  | "projectActions"
  | "projectMenuItems"
  | "projectsStatus"
  | "onRetryProjects"
  | "onNewProject"
  | "onBrowseProjects"
>;
export interface HomeProjectProviderProps extends SidebarProps {
  children: (bindings: ProjectBindings) => ReactNode;
}
function NoProjectFeature({ children }: HomeProjectProviderProps) {
  return children({ projects: [] });
}
function channelRow(row: ConversationChannel): HomeMenuChannel {
  const level = row.notificationLevel;
  return {
    id: row.id,
    name: row.name,
    main:
      row.type === "project" &&
      (row.isMain ?? (!row.folderPath && row.isDefault)),
    unreadCount: row.unreadCount,
    mentionCount: row.unreadNotifications,
    notificationLevel:
      level === "all" ? "all-threads" : level === "muted" ? "mute" : "mentions",
  };
}
// Within a folder the main channel comes first, then creation order (01 C-21).
// channel.list already returns creation order and Array#sort is stable.
function mainFirst(channels: HomeMenuChannel[]): HomeMenuChannel[] {
  return [...channels].sort((a, b) => Number(!!b.main) - Number(!!a.main));
}
function selected({ kind, id }: ScreenLocation): HomeMenuLocation | undefined {
  switch (kind) {
    case "channel":
      return id ? { kind, channelId: id } : undefined;
    case "project-issues":
      return id ? { kind, projectId: id } : undefined;
    case "my-issues":
    case "threads":
    case "sent":
    case "reviews":
    case "later":
      return { kind };
    default:
      return undefined;
  }
}
export function WorkspaceHome({
  ProjectProvider = NoProjectFeature,
  threadsUnreadCount,
  ...p
}: SidebarProps & {
  ProjectProvider?: ComponentType<HomeProjectProviderProps>;
  threadsUnreadCount: number;
}) {
  const client = useQueryClient();
  const channels = useChannels(p);
  useConversationEvents(p);
  const change = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSuccess: () => client.invalidateQueries({ queryKey: key(p) }),
  });
  const joined = (channels.data ?? []).filter(
    (c) =>
      c.joined &&
      !c.archived &&
      (c.type === "workspace" || c.type === "project"),
  );
  const screen = (
    where: HomeMenuLocation,
    projects?: ProjectBindings["projects"],
  ): ScreenLocation => {
    if (where.kind === "channel") {
      const row = joined.find((c) => c.id === where.channelId);
      return {
        kind: where.kind,
        id: where.channelId,
        title: row && `# ${row.name}`,
      };
    }
    if (where.kind === "project-issues") {
      const project = projects?.find((item) => item.id === where.projectId);
      return {
        kind: where.kind,
        id: where.projectId,
        title: project && `${project.name} | Issues`,
      };
    }
    return { kind: where.kind };
  };
  function open(
    where: HomeMenuLocation,
    target: OpenMenuTarget = "default",
    projects?: ProjectBindings["projects"],
  ) {
    p.navigate(
      screen(where, projects),
      target === "default" ? undefined : { target },
    );
  }
  const channel = (channelId: string): HomeMenuLocation => ({
    kind: "channel",
    channelId,
  });
  return (
    <ProjectProvider {...p}>
      {(bindings) => (
        <div className="flex flex-1 flex-col">
          <HomeMenu
            {...bindings}
            threadsUnreadCount={threadsUnreadCount}
            selected={selected(p.location)}
            projects={bindings.projects.map((project) => {
              const rows = joined.filter((c) => c.projectId === project.id);
              const folders = new Map<string, HomeMenuChannel[]>();
              for (const row of rows) {
                if (!row.folderPath) continue;
                const items = folders.get(row.folderPath) ?? [];
                if (!folders.has(row.folderPath))
                  folders.set(row.folderPath, items);
                items.push(channelRow(row));
              }
              return {
                ...project,
                channels: mainFirst(
                  rows.filter((c) => !c.folderPath).map(channelRow),
                ),
                folders: Array.from(folders, ([name, channels]) => ({
                  id: name,
                  name,
                  channels: mainFirst(channels),
                })),
              };
            })}
            projectActions={{
              onOpenIssues: (projectId, target) =>
                open(
                  { kind: "project-issues", projectId },
                  target,
                  bindings.projects,
                ),
              onCopyIssuesLink: (projectId) =>
                change.mutate(() =>
                  copyText(
                    locationUrl({ kind: "project-issues", id: projectId }).href,
                  ),
                ),
              ...bindings.projectActions,
            }}
            workspaceChannels={joined
              .filter((c) => !c.projectId)
              .map(channelRow)}
            channelsStatus={
              channels.isError
                ? "error"
                : channels.isPending
                  ? "loading"
                  : "ready"
            }
            onRetryChannels={() => void channels.refetch()}
            onSelect={(where) => open(where, "default", bindings.projects)}
            onKeep={(where) => p.keepOpen?.(screen(where, bindings.projects))}
            onCreateChannel={(place) =>
              p.navigate({
                kind: "create-channel",
                id:
                  place.kind !== "project"
                    ? undefined
                    : place.folder
                      ? `${place.projectId}/${place.folder}`
                      : place.projectId,
              })
            }
            onBrowseChannels={(place) =>
              p.navigate({
                kind: "channels",
                id: place.kind === "project" ? place.projectId : undefined,
              })
            }
            channelActions={{
              onOpen: (id, target) => open(channel(id), target),
              onCopyLink: (id) =>
                change.mutate(() =>
                  copyText(locationUrl(screen(channel(id))).href),
                ),
              onMarkAsRead: (channelId) =>
                change.mutate(() =>
                  p.command(conversationCommands.markRead, { channelId }),
                ),
              onShowDetails: (id) => open(channel(id)),
              onLeave: (channelId) =>
                change.mutate(() =>
                  p.command(conversationCommands.leaveChannel, { channelId }),
                ),
              onNotificationLevelChange: (channelId, level) =>
                change.mutate(() =>
                  p.command(conversationCommands.setLevel, {
                    channelId,
                    level:
                      level === "mute"
                        ? "muted"
                        : level === "all-threads"
                          ? "all"
                          : "mentions",
                  }),
                ),
            }}
          />
          {change.error && <p role="alert">{change.error.message}</p>}
        </div>
      )}
    </ProjectProvider>
  );
}
