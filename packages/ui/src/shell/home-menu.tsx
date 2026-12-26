import { Button } from "@work-system/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import { DropdownMenuItem } from "@work-system/ui/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import type { ChannelNotificationLevel } from "@work-system/ui/patterns/notifications/notification-level";
import { UnreadBadge } from "@work-system/ui/patterns/unread/unread-badge";
import {
  OpenMenuItems,
  type OpenMenuTarget,
} from "@work-system/ui/shell/open-menu-items";
import {
  CurrentIssueBadge,
  type CurrentIssueBadgeProps,
  SidebarChannelItem,
  SidebarFolderLabel,
  SidebarGroupButton,
  SidebarGroupLabel,
  SidebarItems,
  SidebarItemsError,
  SidebarItemsSeparator,
  SidebarItemsSkeleton,
  SidebarMenuItem,
} from "@work-system/ui/shell/sidebar-menu";
import {
  BookmarkIcon,
  CompassIcon,
  FolderSearchIcon,
  GitPullRequestIcon,
  ListTodoIcon,
  type LucideIcon,
  MessageSquareShareIcon,
  MessageSquareTextIcon,
  PlusIcon,
  RotateCwIcon,
  SearchIcon,
  SettingsIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { Fragment, type ReactNode } from "react";

export type HomeMenuChannel = {
  id: string;
  name: string;
  /** The main channel of its folder (01 C-21). */
  main?: boolean;
  /** Unread threads (01 R-03). */
  unreadCount?: number;
  /** Unread mentions (05 UR-06). */
  mentionCount?: number;
  notificationLevel?: ChannelNotificationLevel;
};

export type HomeMenuFolder = {
  id: string;
  name: string;
  channels: HomeMenuChannel[];
};

export type HomeMenuProject = {
  id: string;
  name: string;
  currentIssue?: CurrentIssueBadgeProps;
  /** The linked local folder was moved or deleted (03 LF-06). */
  folderNotFound?: boolean;
  channels: HomeMenuChannel[];
  folders: HomeMenuFolder[];
};

/** Where Create channel or Browse channels starts. It fills in the Location (01 채널 만들기 Dialog). */
export type HomeMenuChannelPlace =
  | { kind: "workspace" }
  | { kind: "project"; projectId: string; folder?: string };

/** Actions of a channel's right-click menu (01 사이드바의 채널 목록). */
export type HomeMenuChannelActions = {
  onOpen?: (channelId: string, target: OpenMenuTarget) => void;
  onCopyLink?: (channelId: string) => void;
  onMarkAsRead?: (channelId: string) => void;
  onNotificationLevelChange?: (
    channelId: string,
    level: ChannelNotificationLevel,
  ) => void;
  onShowDetails?: (channelId: string) => void;
  onLeave?: (channelId: string) => void;
};

/** Actions of the Issues item and the current Issue Badge of a project (03 사이드바의 Projects 묶음). */
export type HomeMenuProjectActions = {
  onOpenSettings?: (projectId: string) => void;
  onOpenIssues?: (projectId: string, target: OpenMenuTarget) => void;
  onCopyIssuesLink?: (projectId: string) => void;
  /** Opens the thread of the project's current issue. */
  onOpenCurrentIssue?: (projectId: string, target: OpenMenuTarget) => void;
  onCopyCurrentIssueLink?: (projectId: string) => void;
  onClearCurrentIssue?: (projectId: string) => void;
};

/** A place the home menu opens. */
export type HomeMenuLocation =
  | { kind: "threads" }
  | { kind: "sent" }
  | { kind: "later" }
  | { kind: "my-issues" }
  | { kind: "reviews" }
  | { kind: "channel"; channelId: string }
  | { kind: "project-issues"; projectId: string };

type FixedLocation = Extract<
  HomeMenuLocation,
  { kind: "threads" | "sent" | "later" | "my-issues" | "reviews" }
>;

const FIXED_ITEMS: ReadonlyArray<{
  location: FixedLocation;
  label: string;
  icon: LucideIcon;
}> = [
  {
    location: { kind: "threads" },
    label: "Threads",
    icon: MessageSquareTextIcon,
  },
  { location: { kind: "sent" }, label: "Sent", icon: MessageSquareShareIcon },
  { location: { kind: "later" }, label: "Later", icon: BookmarkIcon },
  { location: { kind: "my-issues" }, label: "My issues", icon: ListTodoIcon },
  { location: { kind: "reviews" }, label: "Reviews", icon: GitPullRequestIcon },
];

export type HomeMenuProps = {
  workspaceChannels: HomeMenuChannel[];
  projects: HomeMenuProject[];
  /** The threads count from unread.getSummary (05 UR-06). */
  threadsUnreadCount?: number;
  selected?: HomeMenuLocation;
  onSelect?: (location: HomeMenuLocation) => void;
  /** Double-click on a menu item. With preview tabs (P-038) it opens a tab that stays open. */
  onKeep?: (location: HomeMenuLocation) => void;
  /** The Projects label's plus menu and the empty Projects group (03 PJ-18). */
  onNewProject?: () => void;
  onBrowseProjects?: () => void;
  /** The joined projects while they load, or after they fail. */
  projectsStatus?: "ready" | "loading" | "error";
  onRetryProjects?: () => void;
  projectActions?: HomeMenuProjectActions;
  /** The channels of every group while they load, or after they fail (01 사이드바의 채널 목록). */
  channelsStatus?: "ready" | "loading" | "error";
  onRetryChannels?: () => void;
  onCreateChannel?: (place: HomeMenuChannelPlace) => void;
  onBrowseChannels?: (place: HomeMenuChannelPlace) => void;
  channelActions?: HomeMenuChannelActions;
  /**
   * Items a project label's right-click menu adds after Create channel and
   * Browse channels (03 사이드바의 Projects 묶음). Menu item rows.
   */
  projectMenuItems?: (projectId: string) => ReactNode;
};

export function HomeMenu({
  workspaceChannels,
  projects,
  threadsUnreadCount = 0,
  selected,
  onSelect,
  onKeep,
  onNewProject,
  onBrowseProjects,
  projectsStatus = "ready",
  onRetryProjects,
  projectActions,
  channelsStatus = "ready",
  onRetryChannels,
  onCreateChannel,
  onBrowseChannels,
  channelActions,
  projectMenuItems,
}: HomeMenuProps) {
  const selectedKey = selected ? locationKey(selected) : undefined;

  function itemProps(location: HomeMenuLocation) {
    return {
      active: locationKey(location) === selectedKey,
      onSelect: () => onSelect?.(location),
      onKeep: () => onKeep?.(location),
    };
  }

  function channelItem(channel: HomeMenuChannel, level: 1 | 2) {
    const { id } = channel;
    return (
      <SidebarChannelItem
        key={id}
        level={level}
        name={channel.name}
        main={channel.main}
        unreadCount={channel.unreadCount}
        mentionCount={channel.mentionCount}
        notificationLevel={channel.notificationLevel}
        {...itemProps({ kind: "channel", channelId: id })}
        menu={{
          onOpen: (target) => channelActions?.onOpen?.(id, target),
          onCopyLink: () => channelActions?.onCopyLink?.(id),
          onMarkAsRead: () => channelActions?.onMarkAsRead?.(id),
          onNotificationLevelChange: (level) =>
            channelActions?.onNotificationLevelChange?.(id, level),
          onShowDetails: () => channelActions?.onShowDetails?.(id),
          onLeave: () => channelActions?.onLeave?.(id),
        }}
      />
    );
  }

  function channelArea(
    place: HomeMenuChannelPlace,
    channels: ReactNode,
    empty: boolean,
  ) {
    if (channelsStatus === "loading") {
      return <SidebarItemsSkeleton />;
    }
    if (channelsStatus === "error") {
      return (
        <SidebarItemsError
          message="Couldn't load channels."
          onRetry={onRetryChannels}
        />
      );
    }
    if (empty) {
      // A group without joined channels offers Browse channels (01 C-11).
      return (
        <SidebarMenuItem
          label="Browse channels"
          icon={<CompassIcon />}
          onSelect={() => onBrowseChannels?.(place)}
        />
      );
    }
    return channels;
  }

  const noProjects = projectsStatus === "ready" && projects.length === 0;
  const workspacePlace: HomeMenuChannelPlace = { kind: "workspace" };

  return (
    <nav
      aria-label="Home"
      data-slot="home-menu"
      className="flex flex-1 flex-col"
    >
      <SidebarItems>
        {FIXED_ITEMS.map((item) => (
          <SidebarMenuItem
            key={item.location.kind}
            label={item.label}
            icon={<item.icon />}
            badge={
              item.location.kind === "threads" && threadsUnreadCount > 0 ? (
                <UnreadBadge count={threadsUnreadCount} />
              ) : undefined
            }
            {...itemProps(item.location)}
          />
        ))}
      </SidebarItems>
      <SidebarItemsSeparator />
      <SidebarItems>
        <LabelMenu
          menu={
            <ChannelEntryItems
              onCreate={() => onCreateChannel?.(workspacePlace)}
              onBrowse={() => onBrowseChannels?.(workspacePlace)}
            />
          }
        >
          <SidebarGroupLabel
            type="base"
            label="Workspace"
            menu={{
              label: "Add channel",
              items: (
                <ChannelEntryItems
                  onCreate={() => onCreateChannel?.(workspacePlace)}
                  onBrowse={() => onBrowseChannels?.(workspacePlace)}
                />
              ),
            }}
          />
        </LabelMenu>
        {channelArea(
          workspacePlace,
          workspaceChannels.map((channel) => channelItem(channel, 1)),
          workspaceChannels.length === 0,
        )}
      </SidebarItems>
      <SidebarItemsSeparator />
      <SidebarItems
        spacing="heading"
        className={
          noProjects || projectsStatus === "error" ? "flex-1" : undefined
        }
      >
        <SidebarGroupLabel
          type="base"
          label="Projects"
          menu={{
            label: "Add project",
            items: (
              <>
                <DropdownMenuItem onClick={onNewProject}>
                  <PlusIcon aria-hidden />
                  New project
                </DropdownMenuItem>
                <DropdownMenuItem onClick={onBrowseProjects}>
                  <FolderSearchIcon aria-hidden />
                  Browse projects
                </DropdownMenuItem>
              </>
            ),
          }}
        />
        {projectsStatus === "loading" && <SidebarItemsSkeleton />}
        {projectsStatus === "error" && (
          // The project list's whole place, like No projects yet (P-243).
          <Empty role="alert" data-slot="projects-error">
            <EmptyHeader>
              <EmptyTitle>Couldn't load projects.</EmptyTitle>
            </EmptyHeader>
            <EmptyContent>
              <Button variant="outline" size="sm" onClick={onRetryProjects}>
                <RotateCwIcon data-icon="inline-start" />
                Try again
              </Button>
            </EmptyContent>
          </Empty>
        )}
        {noProjects && (
          <Empty data-slot="no-projects">
            <EmptyHeader>
              <EmptyTitle>No projects yet</EmptyTitle>
            </EmptyHeader>
            <EmptyContent>
              <Button variant="ghost" size="sm" onClick={onNewProject}>
                <PlusIcon data-icon="inline-start" />
                New project
              </Button>
            </EmptyContent>
          </Empty>
        )}
      </SidebarItems>
      {(projectsStatus === "ready" ? projects : []).map((project) => {
        const projectPlace: HomeMenuChannelPlace = {
          kind: "project",
          projectId: project.id,
        };
        const extraItems = projectMenuItems?.(project.id);
        return (
          <SidebarItems key={project.id}>
            <LabelMenu
              menu={
                <>
                  <ChannelEntryItems
                    onCreate={() => onCreateChannel?.(projectPlace)}
                    onBrowse={() => onBrowseChannels?.(projectPlace)}
                  />
                  {extraItems ? (
                    <>
                      <ContextMenuSeparator />
                      {extraItems}
                    </>
                  ) : null}
                </>
              }
            >
              {project.currentIssue ||
              project.folderNotFound ||
              projectActions?.onOpenSettings ? (
                <SidebarGroupLabel
                  type="badge"
                  prominent
                  label={project.name}
                  badge={
                    <span className="flex shrink-0 items-center gap-1">
                      {project.folderNotFound && <FolderNotFoundIcon />}
                      {project.currentIssue && (
                        <CurrentIssueMenu
                          badge={project.currentIssue}
                          onOpen={(target) =>
                            projectActions?.onOpenCurrentIssue?.(
                              project.id,
                              target,
                            )
                          }
                          onCopyLink={() =>
                            projectActions?.onCopyCurrentIssueLink?.(project.id)
                          }
                          onClear={() =>
                            projectActions?.onClearCurrentIssue?.(project.id)
                          }
                        />
                      )}
                      {projectActions?.onOpenSettings && (
                        <SidebarGroupButton
                          label={`Project settings for ${project.name}`}
                          onClick={() =>
                            projectActions.onOpenSettings?.(project.id)
                          }
                        >
                          <SettingsIcon aria-hidden />
                        </SidebarGroupButton>
                      )}
                    </span>
                  }
                />
              ) : (
                <SidebarGroupLabel type="base" prominent label={project.name} />
              )}
            </LabelMenu>
            <ContextMenu>
              <ContextMenuTrigger className="w-full">
                <SidebarMenuItem
                  label="Issues"
                  icon={<ListTodoIcon />}
                  {...itemProps({
                    kind: "project-issues",
                    projectId: project.id,
                  })}
                />
              </ContextMenuTrigger>
              <ContextMenuContent className="w-52">
                <OpenMenuItems
                  frame="sidebar"
                  onOpen={(target) =>
                    projectActions?.onOpenIssues?.(project.id, target)
                  }
                  onCopyLink={() =>
                    projectActions?.onCopyIssuesLink?.(project.id)
                  }
                />
              </ContextMenuContent>
            </ContextMenu>
            {channelArea(
              projectPlace,
              <>
                {project.channels.map((channel) => channelItem(channel, 1))}
                {project.folders.map((folder) => (
                  <Fragment key={folder.id}>
                    <LabelMenu
                      menu={
                        <DropdownMenuItem
                          onClick={() =>
                            onCreateChannel?.({
                              kind: "project",
                              projectId: project.id,
                              folder: folder.name,
                            })
                          }
                        >
                          <PlusIcon aria-hidden />
                          Create channel in {folder.name}
                        </DropdownMenuItem>
                      }
                    >
                      <SidebarFolderLabel name={folder.name} />
                    </LabelMenu>
                    {folder.channels.map((channel) => channelItem(channel, 2))}
                  </Fragment>
                ))}
              </>,
              project.channels.length === 0 && project.folders.length === 0,
            )}
          </SidebarItems>
        );
      })}
    </nav>
  );
}

function locationKey(location: HomeMenuLocation) {
  switch (location.kind) {
    case "channel":
      return `channel:${location.channelId}`;
    case "project-issues":
      return `project-issues:${location.projectId}`;
    default:
      return location.kind;
  }
}

/** Create channel and Browse channels, shared by the label menus and the Workspace plus button. */
function ChannelEntryItems({
  onCreate,
  onBrowse,
}: {
  onCreate: () => void;
  onBrowse: () => void;
}) {
  return (
    <>
      <DropdownMenuItem onClick={onCreate}>
        <PlusIcon aria-hidden />
        Create channel
      </DropdownMenuItem>
      <DropdownMenuItem onClick={onBrowse}>
        <SearchIcon aria-hidden />
        Browse channels
      </DropdownMenuItem>
    </>
  );
}

/** A group or folder label with its right-click menu (01 사이드바의 채널 목록). */
function LabelMenu({
  menu,
  children,
}: {
  menu: ReactNode;
  children: ReactNode;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger className="w-full">{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-52">{menu}</ContextMenuContent>
    </ContextMenu>
  );
}

/** The warning on a project label whose local folder is gone (03 LF-06). */
function FolderNotFoundIcon() {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span className="flex size-4 items-center justify-center" />}
      >
        <TriangleAlertIcon
          aria-label="Folder not found"
          className="size-4 text-badge-amber-foreground"
        />
      </TooltipTrigger>
      <TooltipContent>Folder not found</TooltipContent>
    </Tooltip>
  );
}

/**
 * The current Issue Badge. A click opens the Issue thread, and its right-click
 * menu has the opening items of S-91 and Clear current issue.
 */
function CurrentIssueMenu({
  badge,
  onOpen,
  onCopyLink,
  onClear,
}: {
  badge: CurrentIssueBadgeProps;
  onOpen: (target: OpenMenuTarget) => void;
  onCopyLink: () => void;
  onClear: () => void;
}) {
  return (
    // Keeps the project label's menu closed when the badge's menu opens.
    // biome-ignore lint/a11y/noStaticElementInteractions: only stops the right-click from reaching the label.
    <span className="flex" onContextMenu={(event) => event.stopPropagation()}>
      <ContextMenu>
        <ContextMenuTrigger
          render={
            <button
              type="button"
              aria-label={`Open ${badge.issueKey}`}
              className="flex rounded-full outline-hidden focus-visible:ring-2 focus-visible:ring-sidebar-ring"
              onClick={() => onOpen("default")}
            />
          }
        >
          <CurrentIssueBadge {...badge} />
        </ContextMenuTrigger>
        <ContextMenuContent className="w-52">
          <OpenMenuItems
            frame="sidebar"
            onOpen={onOpen}
            onCopyLink={onCopyLink}
          />
          <ContextMenuSeparator />
          <ContextMenuItem onClick={onClear}>
            <XIcon aria-hidden />
            Clear current issue
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    </span>
  );
}
