import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type ConversationNotification,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import {
  formatExactDateTime,
  shortRelativeTime,
} from "@work-system/ui/lib/date-time";
import {
  type IssueStatus,
  issueStatusLabel,
} from "@work-system/ui/patterns/issue/issue-types";
import type { NotificationItem } from "@work-system/ui/patterns/notifications/notification-item";
import {
  NotificationsMenu,
  type NotificationsSection,
} from "@work-system/ui/patterns/notifications/notifications-menu";
import { useEffect, useState } from "react";
import { notifyFailure } from "../../action-failure";
import { copyText } from "../../clipboard";
import type { NotificationsProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { locationUrl } from "../../location-link";
import {
  dispatchNotificationOpen,
  notificationLocation,
} from "../../notification-target";
import { key, useConversationEvents } from "./data";

import { targetFor } from "./notice-target";
import { cloudAgentServiceNames } from "./post-author";

function isIssueStatus(value: string): value is IssueStatus {
  return Object.hasOwn(issueStatusLabel, value);
}

// The Issue line of the item: status icon with its pull request stage, ID, and title (05 P-191).
// An unknown status has no icon.
function notificationIssue(issue: ConversationNotification["issue"]) {
  const status = issue?.status.replace("_", "-");
  return issue && status && isIssueStatus(status)
    ? {
        id: issue.identifier,
        title: issue.title,
        status,
        pullRequest: issue.pullRequest,
      }
    : undefined;
}

/** The sidebar's notification list (05 NT-12, NT-19). It unmounts when the list closes. */
export function NotificationsSidebar(p: NotificationsProps) {
  useConversationEvents(p);
  const cache = useQueryClient();
  const [section, setSection] = useState<NotificationsSection>("all");
  // NT-19: the item opened last is Active. Closing the list clears it, so it is not saved.
  const [selectedId, setSelectedId] = useState<string>();
  // Short elapsed times such as 5m change every minute.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const list = useInfiniteQuery({
    queryKey: [...key(p), "notices", section],
    initialPageParam: undefined as { at: string; id: string } | undefined,
    queryFn: ({ pageParam, signal }) =>
      p.command(
        c.notifications,
        { filter: section, limit: 50, before: pageParam },
        signal,
      ),
    getNextPageParam: (page) => {
      const last = page.at(-1);
      return last && page.length === 50
        ? { at: last.createdAt, id: last.id }
        : undefined;
    },
  });
  const summary = useQuery({
    queryKey: [...key(p), "unread-summary"],
    queryFn: () => p.command(c.summary, {}),
  });
  const toast = useFrameToastManager();
  const action = useMutation({
    mutationFn: (request: { run: () => Promise<unknown>; title: string }) =>
      request.run(),
    onError: (error, request) =>
      notifyFailure(toast, request.title, error, () => action.mutate(request)),
    onSuccess: () => cache.invalidateQueries({ queryKey: key(p) }),
  });
  const rows = list.data?.pages.flat() ?? [];
  const byId = new Map(rows.map((n) => [n.id, n]));
  // Old entries without a recorded event subtype still retain their time, author and excerpt.
  const items: NotificationItem[] = rows.flatMap((n) =>
    n.event
      ? [
          {
            id: n.id,
            event: n.event,
            actor: n.actor.cloudAgent
              ? {
                  name: n.actor.agent ?? "Agent",
                  cloudAgent: {
                    service: cloudAgentServiceNames[n.actor.cloudAgent.service],
                    connectedBy: n.actor.name,
                    disconnected: n.actor.cloudAgent.disconnected,
                  },
                }
              : {
                  name: n.actor.agent ?? n.actor.name,
                  avatarSrc: n.actor.avatar ?? undefined,
                  isAgent: !!n.actor.agent,
                  isGitHub: !!n.actor.github,
                },
            withAgent: !n.actor.cloudAgent && (n.actor.agent?.trim() || false),
            timestamp: shortRelativeTime(n.createdAt, now),
            timestampTitle: formatExactDateTime(n.createdAt),
            read: n.read,
            // An empty excerpt (a body with no plain text) keeps the Issue line.
            excerpt: n.excerpt || undefined,
            issue: notificationIssue(n.issue),
            threadFirstLine: n.threadFirstLine,
          },
        ]
      : [],
  );
  const perform = (
    id: string,
    title: (name: string) => string,
    fn: (n: ConversationNotification) => Promise<unknown>,
  ) => {
    const n = byId.get(id);
    if (n)
      action.mutate({
        run: () => fn(n),
        title: title(n.threadFirstLine || n.actor.name),
      });
  };
  return (
    <NotificationsMenu
      section={section}
      onSectionChange={setSection}
      selectedId={selectedId}
      unreadCount={summary.isSuccess ? summary.data.notifications : undefined}
      onMarkAllAsRead={p.markAllAsRead}
      markingAllAsRead={p.markingAllAsRead}
      onOpenSettings={() =>
        window.dispatchEvent(
          new CustomEvent("work-system:open-settings", {
            detail: { section: "notifications" },
          }),
        )
      }
      content={
        list.isError && !list.isFetchNextPageError
          ? { state: "error", onRetry: () => void list.refetch() }
          : list.isPending
            ? { state: "loading" }
            : {
                state: "ready",
                notifications: items,
                retryMore:
                  list.isFetchNextPageError && !list.isFetchingNextPage
                    ? () => void list.fetchNextPage()
                    : undefined,
                hasMore: list.hasNextPage,
                loadingMore: list.isFetchingNextPage,
                onLoadMore: () => {
                  if (list.hasNextPage && !list.isFetchingNextPage)
                    void list.fetchNextPage();
                },
              }
      }
      onOpen={(id, placement) => {
        const n = byId.get(id);
        if (!n) return;
        setSelectedId(id);
        const target = targetFor(p.session, n);
        if (placement !== "default") {
          p.navigate(notificationLocation(target), {
            element: "thread",
            target: placement,
          });
        }
        dispatchNotificationOpen(target, {
          openFrame: placement === "default",
          markRead: !n.read,
        });
      }}
      onCopyLink={(id) =>
        perform(
          id,
          (name) => `Couldn't copy the link to ${name}.`,
          (n) =>
            copyText(
              locationUrl(notificationLocation(targetFor(p.session, n))).href,
            ),
        )
      }
      onReadChange={(id, read) =>
        perform(
          id,
          (name) => `Couldn't mark ${name} as ${read ? "read" : "unread"}.`,
          () => p.command(read ? c.readNotes : c.unreadNotes, { ids: [id] }),
        )
      }
      onUnfollow={(id) =>
        perform(
          id,
          (name) => `Couldn't unfollow ${name}.`,
          (n) =>
            p.command(c.unfollow, {
              threadId:
                n.type === "pr_activity" || n.type === "issue_status_changed"
                  ? n.thread.id
                  : (n.thread.parentThreadId ?? n.thread.id),
            }),
        )
      }
      onSaveForLater={(id) =>
        perform(
          id,
          (name) => `Couldn't save ${name} for later.`,
          (n) => p.command(c.save, { threadId: n.thread.id }),
        )
      }
    />
  );
}
