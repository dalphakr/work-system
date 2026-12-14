import { Button } from "@work-system/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { Kbd } from "@work-system/ui/components/ui/kbd";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { Toggle } from "@work-system/ui/components/ui/toggle";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import { LoadMore } from "@work-system/ui/patterns/feed/load-more";
import { IssueStatusIcon } from "@work-system/ui/patterns/issue/issue-status-icon";
import {
  handleNotificationShortcut,
  NotificationContextMenuContent,
  type NotificationItem,
  notificationSentence,
} from "@work-system/ui/patterns/notifications/notification-item";
import {
  ThreadAuthorName,
  ThreadAvatar,
} from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadTimestamp } from "@work-system/ui/patterns/thread/thread-timestamp";
import {
  formatUnreadCount,
  UnreadDot,
} from "@work-system/ui/patterns/unread/unread-badge";
import type { OpenMenuTarget } from "@work-system/ui/shell/open-menu-items";
import {
  SidebarItems,
  SidebarItemsError,
  SidebarPreviewItem,
  SidebarPreviewItemSkeleton,
} from "@work-system/ui/shell/sidebar-menu";
import {
  CheckCheckIcon,
  MessageSquareTextIcon,
  RotateCwIcon,
  SettingsIcon,
} from "lucide-react";
import {
  Fragment,
  type ReactElement,
  type ReactNode,
  useLayoutEffect,
  useRef,
} from "react";

/** All notifications, or only the unread ones. */
export type NotificationsSection = "all" | "unread";

export type NotificationsMenuContent =
  | { state: "loading" }
  | { state: "error"; onRetry?: () => void }
  | {
      state: "ready";
      /** Notifications of the selected section, newest first (05 NT-12). */
      notifications: NotificationItem[];
      /** More notifications to load, 50 at a time. */
      hasMore?: boolean;
      loadingMore?: boolean;
      retryMore?: () => void;
      /** Called when the end of the list scrolls into view. */
      onLoadMore?: () => void;
    };

export interface NotificationsMenuProps {
  section: NotificationsSection;
  onSectionChange?: (section: NotificationsSection) => void;
  content: NotificationsMenuContent;
  unreadCount?: number;
  /** The notification opened last. Its item is Active while its target is open. */
  selectedId?: string;
  /**
   * Click, Enter, and the open items of the right-click menu. Opening marks it read.
   * "background" is ⌘ click, Ctrl click, or a middle click on the item or its time (02 S-63).
   */
  onOpen?: (
    notificationId: string,
    target: OpenMenuTarget | "background",
  ) => void;
  onCopyLink?: (notificationId: string) => void;
  /** Mark as read or Mark as unread, also U. */
  onReadChange?: (notificationId: string, read: boolean) => void;
  onUnfollow?: (notificationId: string) => void;
  /** Save for later, also A. */
  onSaveForLater?: (notificationId: string) => void;
  onMarkAllAsRead?: () => void;
  markingAllAsRead?: boolean;
  /** Opens the Notifications section of the settings (05 설정의 Notifications). */
  onOpenSettings?: () => void;
}

/**
 * The notification list that replaces the sidebar menu while the notifications button is on
 * (05 P-185). Render it as the Sidebar's children with notificationsOpen.
 */
export function NotificationsMenu({
  section,
  onSectionChange,
  content,
  unreadCount,
  selectedId,
  onOpen,
  onCopyLink,
  onReadChange,
  onUnfollow,
  onSaveForLater,
  onMarkAllAsRead,
  markingAllAsRead,
  onOpenSettings,
}: NotificationsMenuProps) {
  const unreadOnly = section === "unread";
  return (
    <section
      aria-label="Notifications"
      data-slot="notifications-menu"
      tabIndex={-1}
      className="flex flex-1 flex-col outline-hidden"
    >
      <SidebarItems className="flex-1">
        <div
          data-slot="notifications-menu-header"
          className="flex h-8 w-full shrink-0 items-center justify-end gap-1 pr-1 pl-2"
        >
          {/* Each action shows only with its handler, so none of them does nothing. */}
          {/* All and Unread as one filter: pressed shows Unread, released shows All. */}
          {/* An outline Toggle reads as a control while off, beside the plain title, and fills */}
          {/* while on so the filter's state reads apart from hover (05 P-191). */}
          {onSectionChange && (
            <Toggle
              variant="outline"
              size="sm"
              pressed={unreadOnly}
              onPressedChange={(pressed) =>
                onSectionChange(pressed ? "unread" : "all")
              }
              className="h-6 shrink-0 border-input px-2 text-xs text-sidebar-foreground hover:bg-sidebar-accent aria-pressed:border-sidebar-primary aria-pressed:bg-sidebar-primary aria-pressed:text-sidebar-primary-foreground aria-pressed:hover:bg-sidebar-primary/90"
            >
              Unread
              {unreadCount !== undefined && (
                <span
                  data-slot="notifications-unread-count"
                  className="tabular-nums"
                >
                  {formatUnreadCount(unreadCount)}
                </span>
              )}
            </Toggle>
          )}
          {onMarkAllAsRead && (
            <MenuHeaderTooltip
              label={
                markingAllAsRead ? "Marking all as read…" : "Mark all as read"
              }
              shortcut="⇧Esc"
            >
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Mark all as read"
                aria-busy={markingAllAsRead || undefined}
                disabled={markingAllAsRead}
                className="text-muted-foreground"
                onClick={onMarkAllAsRead}
              >
                {markingAllAsRead ? (
                  <Spinner aria-hidden />
                ) : (
                  <CheckCheckIcon />
                )}
              </Button>
            </MenuHeaderTooltip>
          )}
          {onOpenSettings && (
            <MenuHeaderTooltip label="Notification settings">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Notification settings"
                className="text-muted-foreground"
                onClick={onOpenSettings}
              >
                <SettingsIcon />
              </Button>
            </MenuHeaderTooltip>
          )}
        </div>
        {content.state === "loading" && (
          <SidebarPreviewItemSkeleton count={5} label="Loading notifications" />
        )}
        {content.state === "error" && (
          // The list's whole place, like No notifications yet (P-243).
          <Empty role="alert" data-slot="notifications-error">
            <EmptyHeader>
              <EmptyTitle>Couldn't load notifications.</EmptyTitle>
            </EmptyHeader>
            {content.onRetry && (
              <EmptyContent>
                <Button variant="outline" size="sm" onClick={content.onRetry}>
                  <RotateCwIcon data-icon="inline-start" />
                  Try again
                </Button>
              </EmptyContent>
            )}
          </Empty>
        )}
        {content.state === "ready" && content.notifications.length === 0 && (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                {unreadOnly ? "You're all caught up" : "No notifications yet"}
              </EmptyTitle>
              {!unreadOnly && (
                <EmptyDescription>
                  Mentions, replies, and updates to threads you follow show up
                  here.
                </EmptyDescription>
              )}
            </EmptyHeader>
          </Empty>
        )}
        {content.state === "ready" &&
          content.notifications.map(({ id, ...notification }) => (
            <NotificationsMenuItem
              key={id}
              notification={notification}
              active={id === selectedId}
              onOpen={(target) => onOpen?.(id, target)}
              onCopyLink={() => onCopyLink?.(id)}
              onReadChange={(read) => onReadChange?.(id, read)}
              onUnfollow={() => onUnfollow?.(id)}
              onSaveForLater={() => onSaveForLater?.(id)}
            />
          ))}
        {content.state === "ready" && content.retryMore && (
          <SidebarItemsError
            message="Couldn't load more notifications."
            className="text-destructive"
            onRetry={content.retryMore}
          />
        )}
        {content.state === "ready" &&
          !content.retryMore &&
          content.hasMore &&
          content.onLoadMore && (
            <LoadMore
              loading={content.loadingMore ?? false}
              onLoadMore={content.onLoadMore}
              label="Loading more notifications"
            />
          )}
      </SidebarItems>
    </section>
  );
}

function NotificationsMenuItem({
  notification,
  active,
  onOpen,
  onCopyLink,
  onReadChange,
  onUnfollow,
  onSaveForLater,
}: {
  notification: Omit<NotificationItem, "id">;
  active: boolean;
  onOpen: (target: OpenMenuTarget | "background") => void;
  onCopyLink: () => void;
  onReadChange: (read: boolean) => void;
  onUnfollow: () => void;
  onSaveForLater: () => void;
}) {
  const {
    actor,
    withAgent,
    event,
    timestamp,
    timestampTitle,
    read = false,
    excerpt,
    attachment,
    issue,
    threadFirstLine,
  } = notification;
  // The Issue sits in the body's place as one line: status, ID, and title (05 사이드바의 알림 목록).
  // Under a body it follows as its own line. A wide attachment without an Issue is clipped.
  // In the preview's place the preview's line clamp adds the ellipsis, so the line must wrap there.
  const issueContent = issue && (
    <>
      <IssueStatusIcon
        status={issue.status}
        pullRequest={issue.pullRequest}
        className="mr-1 inline size-3.5 align-middle"
      />
      {issue.id}{" "}
      <span className={cn(!read && "text-sidebar-foreground")}>
        {issue.title}
      </span>
    </>
  );
  // 05's sentence is split after the actor (P-191): the actor, with "and n others" for grouped
  // reactions, on the first line, and what happened on the second.
  const others =
    event.type === "reaction" && event.others ? event.others : undefined;
  const happening =
    others === undefined
      ? sentenceWithLocation(event)
      : "reacted to your thread";
  const issueLine = issueContent && (
    <span data-slot="notification-issue">{issueContent}</span>
  );
  // An Agent run names its thread under the sentence, so runs read apart (05 P-207): the Issue
  // item of an Issue thread, or the first line of the original post. The request or result
  // follows in the preview's two lines, which keeps the row within a mention's height.
  const isRun = event.type === "agent_run";
  let runThread: ReactNode;
  if (isRun && issueLine) {
    runThread = issueLine;
  } else if (isRun && threadFirstLine) {
    runThread = (
      <span data-slot="notification-thread">
        <MessageSquareTextIcon
          aria-hidden
          className="mr-1 inline size-3.5 align-middle"
        />
        <span className={cn(!read && "text-sidebar-foreground")}>
          {threadFirstLine}
        </span>
      </span>
    );
  }
  const pointsToIssue = !isRun && issueLine;
  const body = excerpt ?? (pointsToIssue || undefined);
  let belowBody: ReactNode;
  if (excerpt && pointsToIssue) {
    belowBody = (
      <span
        data-slot="notification-issue"
        className="block truncate text-xs text-muted-foreground"
      >
        {issueContent}
      </span>
    );
  } else if (!issue && attachment) {
    belowBody = <div className="min-w-0 overflow-hidden">{attachment}</div>;
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger
        data-slot="notifications-menu-item"
        data-read={read || undefined}
        className="w-full"
        onKeyDown={(keyEvent) =>
          handleNotificationShortcut(keyEvent, {
            read,
            onReadChange,
            onSaveForLater,
          })
        }
      >
        <SidebarPreviewItem
          media={
            <ThreadAvatar
              person={actor}
              size="standard"
              withAgent={withAgent}
            />
          }
          title={
            <>
              <ThreadAuthorName person={actor} className="font-semibold" />
              {others !== undefined && ` and ${others} others`}
            </>
          }
          subtitle={happening}
          context={runThread}
          titleMuted={read}
          time={
            <ThreadTimestamp
              label={timestamp}
              exact={timestampTitle}
              className={timestampTitle && "relative"}
              onOpen={onOpen}
            />
          }
          preview={body ?? undefined}
          previewLines={
            event.type === "pr_activity" || (!excerpt && pointsToIssue) ? 1 : 2
          }
          trailing={read ? undefined : <UnreadDot />}
          attachment={belowBody}
          active={active}
          onSelect={onOpen}
        />
      </ContextMenuTrigger>
      <NotificationContextMenuContent
        type={event.type}
        read={read}
        frame="sidebar"
        onOpen={onOpen}
        onCopyLink={onCopyLink}
        onReadChange={onReadChange}
        onUnfollow={onUnfollow}
        onSaveForLater={onSaveForLater}
      />
    </ContextMenu>
  );
}

/**
 * 05's sentence with its location kept readable (05 P-207). The line doesn't break between `#`
 * and the channel name or inside a part of `Project A > # 논의`. A DM's names wrap as words.
 */
function sentenceWithLocation(event: NotificationItem["event"]): ReactNode {
  const sentence = notificationSentence(event);
  const location = "location" in event ? event.location : undefined;
  if (!location || !sentence.endsWith(location)) return sentence;
  const parts = location.split(" > ");
  if (parts.length === 1 && !location.startsWith("#")) return sentence;
  return (
    <>
      {sentence.slice(0, -location.length)}
      <LocationText parts={parts} />
    </>
  );
}

/**
 * The location moves to the next line whole when it fits on one line. Only a location wider
 * than the line breaks, after `>`, and a part wider than the line ends with an ellipsis.
 * CSS has no break priority, so the location is laid out whole and split when it wraps.
 */
function LocationText({ parts }: { parts: string[] }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const location = ref.current;
    const line = location?.parentElement;
    if (!location || !line || typeof ResizeObserver === "undefined") return;
    let width = -1;
    const measure = () => {
      delete location.dataset.split;
      const lineHeight = Number.parseFloat(
        getComputedStyle(location).lineHeight,
      );
      if (location.getBoundingClientRect().height > lineHeight * 1.5) {
        location.dataset.split = "";
      }
    };
    const observer = new ResizeObserver(() => {
      if (line.clientWidth === width) return;
      width = line.clientWidth;
      measure();
    });
    observer.observe(line);
    void document.fonts?.ready.then(measure);
    return () => observer.disconnect();
  }, []);
  return (
    <span
      ref={ref}
      data-slot="notification-location"
      className="inline-block max-w-full align-top data-split:inline"
    >
      {parts.map((part, index) => (
        <Fragment key={part}>
          {index > 0 && " "}
          <span
            data-slot="notification-location-part"
            className="inline-block max-w-full truncate align-top"
          >
            {index < parts.length - 1 ? `${part} >` : part}
          </span>
        </Fragment>
      ))}
    </span>
  );
}

function MenuHeaderTooltip({
  label,
  shortcut,
  children,
}: {
  label: string;
  /** The global shortcut of the same action (02 S-82). */
  shortcut?: string;
  children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent side="bottom">
        {label}
        {shortcut && <Kbd>{shortcut}</Kbd>}
      </TooltipContent>
    </Tooltip>
  );
}
