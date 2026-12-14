import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type ConversationChannel,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import { Button } from "@work-system/ui/components/ui/button";
import {
  formatExactDateTime,
  shortRelativeTime,
} from "@work-system/ui/lib/date-time";
import {
  DmMenu,
  type DmMenuAction,
  type DmMenuConversation,
} from "@work-system/ui/patterns/dm/dm-menu";
import { useEffect, useState } from "react";
import { notifyFailure } from "../../action-failure";
import { copyText } from "../../clipboard";
import type { ScreenProps, SidebarProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { locationUrl } from "../../location-link";
import { key, useConversationEvents } from "./data";
import { type GroupDmDialog, GroupDmDialogs } from "./group-dm";

function newMessage() {
  window.dispatchEvent(new Event("work-system:new-message"));
}
export function dmView(
  room: ConversationChannel,
  viewer: string,
  now = new Date(),
): DmMenuConversation {
  const person = room.participants.find((p) =>
    room.type === "self" ? p.id === viewer : p.id !== viewer,
  );
  // 05 DM-23~DM-25: the server's preview of the latest public post. A server
  // before P-183 leaves it out, and the row shows only the name.
  const post = room.latestPost;
  return {
    id: room.id,
    kind:
      room.type === "self" ? "self" : room.type === "dm" ? "dm" : "group-dm",
    name: room.name,
    muted: room.notificationLevel === "muted",
    unreadCount: room.unreadNotifications,
    unread: room.unread || room.unreadNotifications > 0,
    person: person
      ? { name: person.name, avatarSrc: person.avatar ?? undefined }
      : undefined,
    lastPost: post
      ? {
          byViewer: post.mine,
          byAgent: post.authorCloudAgent
            ? (post.authorAgent ?? undefined)
            : undefined,
          text: post.preview,
          timestamp: shortRelativeTime(post.postedAt, now),
          timestampTitle: formatExactDateTime(post.postedAt),
        }
      : undefined,
    // 05 DM-14: the name already ends with " (deactivated)".
    deactivated: room.type === "dm" && person !== undefined && !person.active,
  };
}
export function dmFailureTitle(
  action: DmMenuAction | "open-in-background",
  name: string,
) {
  switch (action) {
    case "mute":
    case "unmute":
    case "close":
      return `Couldn't ${action} ${name}.`;
    case "mark-as-read":
      return `Couldn't mark ${name} as read.`;
    case "copy-link":
      return `Couldn't copy the link to ${name}.`;
    default:
      return `Couldn't open ${name}.`;
  }
}

export function DmSidebar(
  p: SidebarProps & { keepOpen?: (location: ScreenProps["location"]) => void },
) {
  useConversationEvents(p);

  const cache = useQueryClient();
  const list = useQuery({
    queryKey: [...key(p), "dm"],
    queryFn: () => p.command(c.listDirect, {}),
  });
  const self = list.data?.find((row) => row.type === "self");
  // Short elapsed times such as 5m change every minute.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const [group, setGroup] = useState<{ id: string; dialog: GroupDmDialog }>();
  const toast = useFrameToastManager();
  const act = useMutation({
    onError: (error, request) => {
      const name =
        list.data?.find((row) => row.id === request.id)?.name ??
        "this conversation";
      notifyFailure(toast, dmFailureTitle(request.action, name), error, () =>
        act.mutate(request),
      );
    },
    mutationFn: async ({
      id,
      action,
    }: {
      id: string;
      // 02 S-63: ⌘-click, Ctrl-click, or a middle click opens a background tab.
      action: DmMenuAction | "open-in-background";
    }) => {
      const row = list.data?.find((row) => row.id === id);
      if (!row) return;
      const place = { kind: "channel", id, title: row.name };
      if (action === "copy-link") return copyText(locationUrl(place).href);
      if (action === "conversation-details" || action === "leave") {
        setGroup({ id, dialog: action === "leave" ? "leave" : "details" });
        return;
      }
      if (action === "mark-as-read")
        await p.command(c.markRead, { channelId: id });
      else if (action === "mute" || action === "unmute")
        await p.command(c.setLevel, {
          channelId: id,
          level: action === "mute" ? "muted" : "all",
        });
      else if (action === "close")
        await p.command(c.closeDirect, { channelId: id });
      else {
        p.navigate(place, {
          target:
            action === "open-in-split-view"
              ? "split"
              : action === "open-in-new-tab"
                ? "new-tab"
                : action === "open-in-floating-tab"
                  ? "floating"
                  : action === "open-in-background"
                    ? "background"
                    : undefined,
        });
        return;
      }
      await cache.invalidateQueries({ queryKey: key(p) });
    },
  });
  return (
    <>
      <DmMenu
        content={
          list.error
            ? { state: "error", onRetry: () => void list.refetch() }
            : list.data && self
              ? {
                  state: "ready",
                  selfChat: dmView(self, p.session.member.id, now),
                  conversations: list.data
                    .filter((row) => row.type !== "self")
                    .map((row) => dmView(row, p.session.member.id, now)),
                }
              : { state: "loading" }
        }
        selectedId={p.location.id}
        onSelect={(id, target) =>
          act.mutate({
            id,
            action: target === "background" ? "open-in-background" : "open",
          })
        }
        onKeep={(id) => {
          const row = list.data?.find((r) => r.id === id);
          if (row) p.keepOpen?.({ kind: "channel", id, title: row.name });
        }}
        onAction={(id, action) => act.mutate({ id, action })}
        onNewMessage={newMessage}
      />

      {group && (
        <GroupDmDialogs
          session={p.session}
          command={p.command}
          channelId={group.id}
          dialog={group.dialog}
          onDialogChange={(dialog) =>
            setGroup(dialog ? { id: group.id, dialog } : undefined)
          }
        />
      )}
    </>
  );
}
export function NewDm() {
  useEffect(newMessage, []);
  return (
    <Button variant="outline" onClick={newMessage}>
      New message
    </Button>
  );
}
