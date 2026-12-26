import "./focus.css";
import { Badge } from "@work-system/ui/components/ui/badge";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { Kbd } from "@work-system/ui/components/ui/kbd";
import { Separator } from "@work-system/ui/components/ui/separator";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import { IssueStatusIcon } from "@work-system/ui/patterns/issue/issue-status-icon";
import type { IssueStatus } from "@work-system/ui/patterns/issue/issue-types";
import {
  type ChannelNotificationLevel,
  channelNotificationLevels,
} from "@work-system/ui/patterns/notifications/notification-level";
import { UnreadBadge } from "@work-system/ui/patterns/unread/unread-badge";
import {
  OpenMenuItems,
  type OpenMenuTarget,
} from "@work-system/ui/shell/open-menu-items";
import {
  BellIcon,
  BellOffIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  EllipsisIcon,
  FolderIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  HashIcon,
  InfoIcon,
  LogOutIcon,
  MailOpenIcon,
  PlusIcon,
} from "lucide-react";
import { type MouseEvent, type ReactNode, useId } from "react";

/**
 * Space between sidebar rows, so rows with a background don't touch (P-182).
 * SidebarItems sets it with a Tailwind gap. Lists that place rows themselves, such
 * as the virtualized file tree, use this number.
 */
export const SIDEBAR_ROW_GAP_PX = 2;

export type SidebarItemsProps = {
  /**
   * "group" ends with the 16px gap used between menu groups.
   * "heading" holds only a label for the groups that follow and ends with 8px.
   */
  spacing?: "group" | "heading";
  className?: string;
  children: ReactNode;
};

/** A block of sidebar menu rows ("Sidebar Items" in Figma). Rows are SIDEBAR_ROW_GAP_PX apart. */
export function SidebarItems({
  spacing = "group",
  className,
  children,
}: SidebarItemsProps) {
  return (
    <div
      data-slot="sidebar-items"
      className={cn(
        "flex w-full flex-col gap-0.5 px-1",
        spacing === "group" ? "pb-4" : "pb-2",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function SidebarItemsSeparator() {
  return (
    <div data-slot="sidebar-items-separator" className="w-full px-3">
      <Separator />
    </div>
  );
}

/** A plus button at the end of a group label that opens a menu, such as Create channel and Browse channels. */
export type SidebarGroupLabelMenu = {
  label: string;
  hideTooltip?: boolean;
  /** DropdownMenuItem rows. */
  items: ReactNode;
};

export type SidebarGroupLabelProps = {
  label: string;
  /** A leading 16px icon, such as layers for a schema. */
  icon?: ReactNode;
  /** Status indicators immediately after the name, such as a lock and multiple Badges. */
  afterLabel?: ReactNode;
  active?: boolean;
  /** The name's activation event carries modifiers for the tab opening policy (02 S-06). */
  onSelect?: (event: MouseEvent<HTMLButtonElement>) => void;
  /** Double-click the name to keep the preview tab (P-038). */
  onKeep?: () => void;
  /** Supplying a state shows the disclosure. The caller renders the group's rows. */
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
} & (
  | { type: "base"; menu?: SidebarGroupLabelMenu }
  | {
      type: "project";
      /** The same items as the project row's context menu. */
      items: ReactNode;
      badge?: ReactNode;
    }
  | {
      type: "action";
      actionLabel: string;
      /** Shown in the button's Tooltip (02 S-82). */
      actionShortcut?: string;
      onAction?: () => void;
    }
  | {
      type: "badge";
      /** The trailing Badge, e.g. a project's independently clickable current issue. */
      badge?: ReactNode;
      menu?: SidebarGroupLabelMenu;
    }
);

const groupLabelButton =
  "flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring [&_svg]:size-4";

export function SidebarGroupButton({
  label,
  shortcut,
  onClick,
  children,
}: {
  label: string;
  shortcut?: string;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            className={groupLabelButton}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {label}
        {shortcut && <Kbd>{shortcut}</Kbd>}
      </TooltipContent>
    </Tooltip>
  );
}

export function SidebarGroupLabel(props: SidebarGroupLabelProps) {
  const { label, icon, afterLabel, active, onSelect, onKeep, collapsed } =
    props;
  const statusId = useId();
  const project = props.type === "project";
  const menu: SidebarGroupLabelMenu | undefined = project
    ? { label: `More actions for ${label}`, items: props.items }
    : props.type === "action"
      ? undefined
      : props.menu;
  const hasEnd =
    props.type !== "base" || menu !== undefined || collapsed !== undefined;
  const selectable = onSelect !== undefined || onKeep !== undefined;
  const name = (
    <>
      {icon && (
        <span
          aria-hidden="true"
          className="flex size-4 shrink-0 items-center justify-center [&_svg]:size-4"
        >
          {icon}
        </span>
      )}
      <span className={cn("min-w-0 truncate", !afterLabel && "flex-1")}>
        {label}
      </span>
    </>
  );
  return (
    <div
      data-slot="sidebar-group-label"
      aria-current={!selectable && active ? "page" : undefined}
      className={cn(
        "flex w-full items-center gap-2 rounded-md text-xs font-medium",
        project && "group/project relative h-8",
        hasEnd ? "py-1.5 pr-1 pl-2" : "p-2",
        selectable && "py-0 pl-0",
        props.type === "action" || (props.type === "base" && icon)
          ? "text-muted-foreground"
          : "text-sidebar-foreground",
        active && "bg-sidebar-accent",
      )}
    >
      {selectable ? (
        <button
          type="button"
          aria-current={active ? "page" : undefined}
          aria-describedby={afterLabel ? statusId : undefined}
          className={cn(
            "flex min-h-8 min-w-0 items-center gap-2 rounded-md pl-2 text-left outline-hidden hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring",
            !afterLabel && "flex-1",
          )}
          onClick={(event) => {
            if (!onKeep || event.detail < 2) onSelect?.(event);
          }}
          onDoubleClick={onKeep}
        >
          {name}
        </button>
      ) : (
        name
      )}
      {afterLabel && (
        <span
          id={statusId}
          className="flex min-w-min flex-1 flex-wrap items-center gap-1"
        >
          {afterLabel}
        </span>
      )}
      {props.type === "badge" && props.badge}
      {props.type === "action" && (
        <SidebarGroupButton
          label={props.actionLabel}
          shortcut={props.actionShortcut}
          onClick={props.onAction}
        >
          <PlusIcon />
        </SidebarGroupButton>
      )}
      {menu && (
        <span
          className={
            project && props.badge
              ? "flex shrink-0 items-center gap-1"
              : "contents"
          }
        >
          <DropdownMenu>
            <Tooltip disabled={menu.hideTooltip}>
              <TooltipTrigger
                render={
                  <DropdownMenuTrigger
                    aria-label={menu.label}
                    className={cn(
                      groupLabelButton,
                      // Keep the trigger tabbable without reserving a gap at rest.
                      project &&
                        "absolute w-0 overflow-hidden opacity-0 group-hover/project:static group-hover/project:w-5 group-hover/project:opacity-100 group-focus-within/project:static group-focus-within/project:w-5 group-focus-within/project:opacity-100 aria-expanded:static aria-expanded:w-5 aria-expanded:bg-sidebar-accent aria-expanded:opacity-100",
                    )}
                  />
                }
              >
                {project ? (
                  <EllipsisIcon aria-hidden />
                ) : (
                  <PlusIcon aria-hidden />
                )}
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {project ? "More actions" : menu.label}
              </TooltipContent>
            </Tooltip>
            <DropdownMenuContent
              align="start"
              className={project ? "w-52" : "w-48"}
            >
              {menu.items}
            </DropdownMenuContent>
          </DropdownMenu>
          {project && props.badge}
        </span>
      )}
      {collapsed !== undefined && (
        <button
          type="button"
          aria-label={`${collapsed ? "Expand" : "Collapse"} ${label}`}
          aria-expanded={!collapsed}
          disabled={!props.onCollapsedChange}
          className={groupLabelButton}
          onClick={() => props.onCollapsedChange?.(!collapsed)}
        >
          {collapsed ? <ChevronRightIcon /> : <ChevronDownIcon />}
        </button>
      )}
    </div>
  );
}

/** A folder heading inside a project. Its channels follow as SidebarSubMenuItem rows. */
export function SidebarFolderLabel({ name }: { name: string }) {
  return (
    <div
      data-slot="sidebar-folder-label"
      className="flex w-full items-center gap-2 rounded-md p-2 text-xs font-medium text-muted-foreground"
    >
      <FolderIcon className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{name}</span>
    </div>
  );
}

export type SidebarMenuItemProps = {
  label: string;
  labelPlaceholder?: ReactNode;
  /** Additional context for screen readers without changing the row name. */
  description?: string;
  disabled?: boolean;
  tabIndex?: number;
  /** A 16px icon, usually a lucide icon. */
  icon: ReactNode;
  active?: boolean;
  /**
   * The Figma Badge type: a Badge or dot at the right end, such as the unread count (05 UR-06).
   * The row's right padding shrinks to 4px around it.
   */
  badge?: ReactNode;
  /** A muted channel or DM (05 NS-01, NS-02): the label dims and bell-off follows it. */
  muted?: boolean;
  /** Dims only the label, e.g. for a disabled plugin whose details can still open. */
  dimmed?: boolean;
  onSelect?: () => void;
  /** Double-click. With preview tabs (P-038) it opens the menu in a tab that stays open. */
  onKeep?: () => void;
};

function SidebarMenuItemLabel({
  label,
  labelPlaceholder,
  badge,
  muted,
  dimmed,
}: Pick<
  SidebarMenuItemProps,
  "label" | "labelPlaceholder" | "badge" | "muted" | "dimmed"
>) {
  return (
    <>
      {labelPlaceholder ?? (
        <span
          className={cn(
            "min-w-0 flex-1 truncate",
            (muted || dimmed) && "text-muted-foreground",
          )}
        >
          {label}
        </span>
      )}
      {muted && (
        <BellOffIcon
          aria-label="Muted"
          className="size-4 shrink-0 text-muted-foreground"
        />
      )}
      {badge}
    </>
  );
}

function SidebarRowButton({
  label,
  labelPlaceholder,
  description,
  disabled,
  tabIndex,
  nested,
  icon,
  active = false,
  badge,
  muted = false,
  dimmed = false,
  onSelect,
  onKeep,
}: SidebarMenuItemProps & { nested?: boolean }) {
  return (
    <button
      type="button"
      data-slot={nested ? undefined : "sidebar-menu-item"}
      disabled={disabled}
      tabIndex={tabIndex}
      aria-current={active ? "page" : undefined}
      aria-label={labelPlaceholder ? label : undefined}
      aria-description={description}
      className={cn(
        "flex w-full min-w-0 items-center gap-2 rounded-md text-left text-sm text-sidebar-foreground outline-hidden hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:pointer-events-none disabled:opacity-50 aria-[current=page]:bg-sidebar-accent aria-[current=page]:text-sidebar-accent-foreground",
        // token-check-ignore-next-line: keep the nested icon at 25px indentation plus 8px padding inside the full-width target.
        nested ? "h-7 pr-2 pl-8.25" : "h-8 px-2 py-1.5",
        badge && "pr-1",
      )}
      onClick={onSelect}
      onDoubleClick={onKeep}
    >
      <span className="flex size-4 shrink-0 items-center justify-center text-sidebar-foreground [&_svg]:size-4">
        {icon}
      </span>
      <SidebarMenuItemLabel
        label={label}
        labelPlaceholder={labelPlaceholder}
        badge={badge}
        muted={muted}
        dimmed={dimmed}
      />
    </button>
  );
}

/** A first-level sidebar row ("Sidebar Item / Expanded / 1st Level" in Figma). */
export function SidebarMenuItem(props: SidebarMenuItemProps) {
  return <SidebarRowButton {...props} />;
}

/** A second-level sidebar row ("Sidebar Item / Expanded / 2nd Level" in Figma). */
export function SidebarSubMenuItem(props: SidebarMenuItemProps) {
  return (
    <div
      data-slot="sidebar-sub-menu-item"
      // With the 2px row gap the row is 30px, so the 28px buttons stay 4px apart as in Figma.
      className="relative flex h-7.5 w-full items-center"
    >
      <span
        aria-hidden="true"
        // The guide line reaches 1px into the row gap on each side so consecutive rows join.
        className="pointer-events-none absolute -inset-y-px left-3.75 w-px bg-sidebar-border"
      />
      <SidebarRowButton {...props} nested />
    </div>
  );
}

export type SidebarPreviewItemProps = {
  /** A 32px Avatar. A group or an Agent puts its 16px icon in the Avatar fallback. */
  media: ReactNode;
  /** The first line, cut to one line. It is also the open control's name. */
  title: ReactNode;
  /** Right after the title on the first line, such as bell-off for a muted DM (05 P-192). */
  titleMark?: ReactNode;
  /** Dims the title: a read notification, a muted DM, or a deactivated member. */
  titleMuted?: boolean;
  /** At the right end of the first line, such as a relative time from ThreadTimestamp. */
  time?: ReactNode;
  /**
   * Up to two lines under the title in medium weight, such as what happened in a notification
   * (05 P-191). It joins the title in the open control's name. Dimmed with the title.
   */
  subtitle?: ReactNode;
  /**
   * One line between the subtitle and the preview, cut with an ellipsis, such as the thread an
   * Agent run belongs to (05 P-207). It describes the open control before the preview.
   */
  context?: ReactNode;
  /** Up to two lines under the title, cut with an ellipsis. */
  preview?: ReactNode;
  /** One line for a preview that is a title, such as the PR title of a pull request activity. */
  previewLines?: 1 | 2;
  /**
   * Marks at the right end of the preview line, such as an unread Badge or dot. With a subtitle,
   * or without a preview, they follow the time. Their labels describe the title.
   */
  trailing?: ReactNode;
  /** Below the preview, such as the Issue item of an Issue notification. */
  attachment?: ReactNode;
  active?: boolean;
  /**
   * Click or Enter. "background" is ⌘ click, Ctrl click, or a middle click: a new main tab
   * beside the active one that stays in the background (02 S-63).
   */
  onSelect?: (target: "default" | "background") => void;
  /** Double-click. With preview tabs (P-038) it keeps the tab open. */
  onKeep?: () => void;
};

/**
 * A sidebar row with a recent item under its title ("Sidebar Preview Item"), shared by the
 * DM list and the notification list (05 P-183, P-185). The title is the open control and
 * its hit area covers the row, the attachment included. An interactive time needs `relative`
 * to sit above it.
 */
export function SidebarPreviewItem({
  media,
  title,
  titleMark,
  titleMuted = false,
  time,
  subtitle,
  context,
  preview,
  previewLines = 2,
  trailing,
  attachment,
  active = false,
  onSelect,
  onKeep,
}: SidebarPreviewItemProps) {
  const titleId = useId();
  const titleMarkId = useId();
  const subtitleId = useId();
  const contextId = useId();
  const previewId = useId();
  const trailingId = useId();
  const hasSubtitle = subtitle !== undefined && subtitle !== null;
  const hasContext = context !== undefined && context !== null;
  const hasPreview = preview !== undefined && preview !== null;
  const marks = (height: "h-4" | "h-5") =>
    trailing ? (
      <span
        id={trailingId}
        className={cn("flex shrink-0 items-center gap-1.5", height)}
      >
        {trailing}
      </span>
    ) : null;
  const describedBy = [
    titleMark && titleMarkId,
    hasContext && contextId,
    hasPreview && previewId,
    trailing && trailingId,
  ]
    .filter(Boolean)
    .join(" ");
  // The marks follow the time when a subtitle needs the full width of the second line.
  const marksOnPreview = hasPreview && !hasSubtitle;
  return (
    <div
      data-slot="sidebar-preview-item"
      data-active={active || undefined}
      className={cn(
        "relative flex w-full gap-2 rounded-md p-2 text-sidebar-foreground hover:bg-sidebar-accent",
        hasSubtitle || hasContext || hasPreview || attachment
          ? "items-start"
          : "items-center",
        active && "bg-sidebar-accent text-sidebar-accent-foreground",
      )}
    >
      <span className="flex shrink-0">{media}</span>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-5 min-w-0 items-center gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <button
              type="button"
              aria-current={active ? "page" : undefined}
              aria-labelledby={
                hasSubtitle ? `${titleId} ${subtitleId}` : undefined
              }
              aria-describedby={describedBy || undefined}
              className={cn(
                "min-w-0 truncate text-left text-sm outline-hidden after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-sidebar-ring",
                titleMuted && "text-muted-foreground",
              )}
              onClick={(event) =>
                onSelect?.(
                  event.metaKey || event.ctrlKey ? "background" : "default",
                )
              }
              onAuxClick={(event) => {
                if (event.button !== 1 || !onSelect) return;
                event.preventDefault();
                onSelect("background");
              }}
              onDoubleClick={onKeep}
            >
              <span id={titleId}>{title}</span>
            </button>
            {titleMark && (
              <span
                id={titleMarkId}
                data-slot="sidebar-preview-item-title-mark"
                className="flex shrink-0 items-center text-muted-foreground"
              >
                {titleMark}
              </span>
            )}
          </div>
          {time !== undefined && (
            <span className="flex shrink-0 text-xs text-muted-foreground">
              {time}
            </span>
          )}
          {!marksOnPreview && marks("h-5")}
        </div>
        {hasSubtitle && (
          <div
            id={subtitleId}
            data-slot="sidebar-preview-item-subtitle"
            className={cn(
              "line-clamp-2 min-w-0 text-xs font-medium break-words",
              titleMuted ? "text-muted-foreground" : "text-sidebar-foreground",
            )}
          >
            {subtitle}
          </div>
        )}
        {hasContext && (
          <div
            id={contextId}
            data-slot="sidebar-preview-item-context"
            className="min-w-0 truncate text-xs text-muted-foreground"
          >
            {context}
          </div>
        )}
        {hasPreview && (
          <div className="flex min-w-0 items-start gap-2">
            <div
              id={previewId}
              data-slot="sidebar-preview-item-preview"
              className={cn(
                "min-w-0 flex-1 text-xs break-words text-muted-foreground [&_*]:inline",
                previewLines === 1 ? "line-clamp-1" : "line-clamp-2",
              )}
            >
              {preview}
            </div>
            {marksOnPreview && marks("h-4")}
          </div>
        )}
        {attachment && (
          <div
            data-slot="sidebar-preview-item-attachment"
            className="flex flex-col pt-1"
          >
            {attachment}
          </div>
        )}
      </div>
    </div>
  );
}

/** Rows of SidebarPreviewItem while a list loads: an Avatar, the title, and one preview line. */
export function SidebarPreviewItemSkeleton({
  count = 3,
  label,
}: {
  count?: number;
  /** The status name, such as Loading conversations. */
  label: string;
}) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-0.5">
      {Array.from({ length: count }, (_, index) => (
        <div
          key={index}
          data-slot="sidebar-preview-item-skeleton"
          className="flex w-full items-start gap-2 p-2"
        >
          <Skeleton className="size-8 shrink-0 rounded-full" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5 pt-1">
            <Skeleton
              className={cn("h-3", index % 2 === 0 ? "w-24" : "w-32")}
            />
            <Skeleton className="h-3 w-full" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Actions of a channel's right-click menu (01 사이드바의 채널 목록, 05 알림 수준). */
export type SidebarChannelMenu = {
  onOpen?: (target: OpenMenuTarget) => void;
  onCopyLink?: () => void;
  onMarkAsRead?: () => void;
  onNotificationLevelChange?: (level: ChannelNotificationLevel) => void;
  onShowDetails?: () => void;
  onLeave?: () => void;
};

export type SidebarChannelItemProps = {
  /** 1: a workspace channel or a channel of the top-level folder. 2: a channel inside a folder. */
  level: 1 | 2;
  name: string;
  /** The main channel of its folder (01 C-21). */
  main?: boolean;
  active?: boolean;
  /** Unread threads (01 R-03). */
  unreadCount?: number;
  /** Unread mentions, which emphasize the count (05 UR-06). */
  mentionCount?: number;
  /** Mute dims the item and counts only mentions (05 NS-01). */
  notificationLevel?: ChannelNotificationLevel;
  onSelect?: () => void;
  onKeep?: () => void;
  menu?: SidebarChannelMenu;
};

/**
 * A channel in the home menu, shared by the Workspace group and project
 * groups. Right-click opens its menu.
 */
export function SidebarChannelItem({
  level,
  name,
  main = false,
  active = false,
  unreadCount = 0,
  mentionCount = 0,
  notificationLevel = "mentions",
  onSelect,
  onKeep,
  menu,
}: SidebarChannelItemProps) {
  const muted = notificationLevel === "mute";
  // A muted channel counts only mentions (05 NS-01).
  const count = muted ? mentionCount : unreadCount;
  const Item = level === 1 ? SidebarMenuItem : SidebarSubMenuItem;

  return (
    <ContextMenu>
      <ContextMenuTrigger data-slot="sidebar-channel-item" className="w-full">
        <Item
          label={name}
          description={main ? "Main channel" : undefined}
          icon={<HashIcon />}
          active={active}
          badge={
            count > 0 && (
              <UnreadBadge count={count} emphasized={mentionCount > 0} />
            )
          }
          muted={muted}
          onSelect={onSelect}
          onKeep={onKeep}
        />
      </ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        <SidebarChannelMenuItems
          notificationLevel={notificationLevel}
          {...menu}
        />
      </ContextMenuContent>
    </ContextMenu>
  );
}

/**
 * Items of a channel's right-click menu: the opening items of 02 S-91, then
 * Mark as read, Notifications, Channel details, and Leave channel.
 */
export function SidebarChannelMenuItems({
  notificationLevel,
  onOpen,
  onCopyLink,
  onMarkAsRead,
  onNotificationLevelChange,
  onShowDetails,
  onLeave,
}: SidebarChannelMenu & { notificationLevel: ChannelNotificationLevel }) {
  return (
    <>
      <OpenMenuItems frame="sidebar" onOpen={onOpen} onCopyLink={onCopyLink} />
      <ContextMenuSeparator />
      <ContextMenuItem onClick={onMarkAsRead}>
        <MailOpenIcon aria-hidden />
        Mark as read
      </ContextMenuItem>
      <ContextMenuSub>
        <ContextMenuSubTrigger>
          <BellIcon aria-hidden />
          Notifications
        </ContextMenuSubTrigger>
        <ContextMenuSubContent className="w-72">
          <ContextMenuRadioGroup
            value={notificationLevel}
            onValueChange={(value) => {
              const picked = channelNotificationLevels.find(
                (option) => option.value === value,
              );
              if (picked !== undefined) {
                onNotificationLevelChange?.(picked.value);
              }
            }}
          >
            {channelNotificationLevels.map((option) => (
              <ContextMenuRadioItem key={option.value} value={option.value}>
                <option.icon aria-hidden />
                <span className="flex min-w-0 flex-col">
                  <span>{option.label}</span>
                  <span className="text-muted-foreground">
                    {option.description}
                  </span>
                </span>
              </ContextMenuRadioItem>
            ))}
          </ContextMenuRadioGroup>
        </ContextMenuSubContent>
      </ContextMenuSub>
      <ContextMenuItem onClick={onShowDetails}>
        <InfoIcon aria-hidden />
        Channel details
      </ContextMenuItem>
      <ContextMenuItem onClick={onLeave}>
        <LogOutIcon aria-hidden />
        Leave channel
      </ContextMenuItem>
    </>
  );
}

export type SidebarItemsSkeletonProps = {
  /** Three rows for channels and databases, four for Custom Apps. */
  count?: number;
};

/** Sidebar rows in a group whose items are loading. */
export function SidebarItemsSkeleton({
  count = 3,
}: SidebarItemsSkeletonProps = {}) {
  return Array.from({ length: count }, (_, index) => (
    <div
      key={index}
      data-slot="sidebar-items-skeleton"
      className="flex h-8 w-full items-center gap-2 px-2"
    >
      <Skeleton className="size-4" />
      <Skeleton className="h-3 w-24" />
    </div>
  ));
}

/** A group whose items didn't load, a line such as Couldn't load channels. with Try again (P-243). */
export function SidebarItemsError({
  message,
  onRetry,
  className,
}: {
  message: string;
  onRetry?: () => void;
  className?: string;
}) {
  return (
    <div
      role="alert"
      data-slot="sidebar-items-error"
      className={cn(
        "flex w-full items-center gap-2 py-1.5 pr-1 pl-2 text-sm text-muted-foreground",
        className,
      )}
    >
      <CircleAlertIcon
        aria-hidden
        className="size-4 shrink-0 text-destructive"
      />
      <span className="min-w-0 flex-1 wrap-anywhere text-destructive">
        {message}
      </span>
      <RetryButton size="sm" className="text-foreground" onClick={onRetry} />
    </div>
  );
}

export type CurrentIssueBadgeProps = {
  /** Issue ID such as PRA-001. */
  issueKey: string;
} /** "draft" while the PR is a draft, "open" once the PR is open. */ & (
  | { stage: "draft" | "open" }
  /** No PR yet. The badge shows the issue's status icon (PM decision on 03 PJ-18). */
  | { stage: "none"; status: IssueStatus }
);

export function CurrentIssueBadge(props: CurrentIssueBadgeProps) {
  return (
    <Badge variant={props.stage === "open" ? "green" : "secondary"}>
      <CurrentIssueBadgeIcon {...props} />
      {props.issueKey}
    </Badge>
  );
}

function CurrentIssueBadgeIcon(props: CurrentIssueBadgeProps) {
  if (props.stage === "none") {
    return (
      <IssueStatusIcon
        status={props.status}
        variant="group"
        className="text-current"
      />
    );
  }
  return props.stage === "open" ? (
    <GitPullRequestIcon />
  ) : (
    <GitPullRequestDraftIcon />
  );
}
