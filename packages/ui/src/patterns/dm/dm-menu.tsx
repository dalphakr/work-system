import { Button } from "@work-system/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { cn } from "@work-system/ui/lib/utils";
import { ThreadTimestamp } from "@work-system/ui/patterns/thread/thread-timestamp";
import {
  UnreadBadge,
  UnreadDot,
} from "@work-system/ui/patterns/unread/unread-badge";
import { OpenMenuItems } from "@work-system/ui/shell/open-menu-items";
import { placementMenuActions } from "@work-system/ui/shell/open-placement-menu";
import {
  SidebarGroupLabel,
  SidebarItems,
  SidebarPreviewItem,
  SidebarPreviewItemSkeleton,
} from "@work-system/ui/shell/sidebar-menu";
import {
  BellIcon,
  BellOffIcon,
  InfoIcon,
  LogOutIcon,
  MailOpenIcon,
  PlusIcon,
  RotateCwIcon,
  XIcon,
} from "lucide-react";
import type * as React from "react";

import { type DmConversation, DmIcon, GroupDmAvatar } from "./dm-conversation";

/**
 * The latest post the viewer can see in the DM (05 DM-23, DM-24): public threads and replies,
 * not Private posts, activity lines, or deleted posts.
 */
export interface DmLastPost {
  /** The viewer wrote it. The preview starts with `You: ` (05 DM-25). */
  byViewer?: boolean;
  /** A cloud agent wrote it, in the self chat. The preview starts with `{alias}: ` (P-249). */
  byAgent?: string;
  /**
   * The preview the server made for the viewer (05 DM-25): the body as plain text, or
   * `Image`, `Code`, a file name, `Widget`, `Embed`, or `Shared a thread`.
   */
  text: string;
  /** The posted time from shortRelativeTime, such as `5m` or `Yesterday` (디자인 06). */
  timestamp: string;
  /** The exact date and time from formatExactDateTime. Adds the tooltip and a keyboard stop. */
  timestampTitle?: string;
}

export interface DmMenuConversation extends DmConversation {
  /**
   * Unread notifications from this DM, not counting quiet ones. For a muted DM,
   * only unread mentions (05 UR-06). Shown as an emphasized Badge.
   */
  unreadCount?: number;
  /** The DM has unread threads or replies. Shown as a dot when `unreadCount` is 0. */
  unread?: boolean;
  /** The DM's notification level is Mute (05 NS-02). */
  muted?: boolean;
  /** Leave it out when the viewer can see no post in the DM: the item shows only the name. */
  lastPost?: DmLastPost;
  /** The other person of a 1:1 DM is deactivated (05 DM-14). Dims the Avatar and the name. */
  deactivated?: boolean;
}

/**
 * Items of the right-click menu. The first five are the common items of 02 S-91.
 * `Open in drawer` is left out because the sidebar isn't inside a tab. A group
 * DM adds `conversation-details` and `leave` (05 DM-15, DM-17).
 */
export type DmMenuAction =
  | "open"
  | "open-in-new-tab"
  | "open-in-split-view"
  | "open-in-floating-tab"
  | "copy-link"
  | "mark-as-read"
  | "mute"
  | "unmute"
  | "close"
  | "conversation-details"
  | "leave";

export type DmMenuContent =
  | { state: "loading" }
  | { state: "error"; onRetry?: () => void }
  | {
      state: "ready";
      /** Pinned to the top (05 DM-09). */
      selfChat: DmMenuConversation;
      /** The other open DMs, latest post first (05 DM-09, DM-23). */
      conversations: DmMenuConversation[];
    };

export interface DmMenuProps {
  content: DmMenuContent;
  /** The conversation open in the active frame. Its item is Active. */
  selectedId?: string;
  /**
   * Click or Enter opens the conversation by the sidebar setting (02 S-06, P-038).
   * "background" is ⌘ click, Ctrl click, or a middle click on the item or its time (02 S-63).
   */
  onSelect?: (conversationId: string, target: "default" | "background") => void;
  /** Double-click. With preview tabs it keeps the tab open (P-038). */
  onKeep?: (conversationId: string) => void;
  onAction?: (conversationId: string, action: DmMenuAction) => void;
  /** The plus of the group label, its right-click menu, and the empty state button. */
  onNewMessage?: () => void;
}

/** The sidebar menu of the DM app (05 DM 앱의 사이드바 메뉴), with each DM's latest post (P-183). */
export function DmMenu({
  content,
  selectedId,
  onSelect,
  onKeep,
  onAction,
  onNewMessage,
}: DmMenuProps) {
  const noConversations =
    content.state === "ready" && content.conversations.length === 0;
  return (
    <nav
      aria-label="Direct messages"
      data-slot="dm-menu"
      className="flex flex-1 flex-col"
    >
      <SidebarItems
        className={
          noConversations || content.state === "error" ? "flex-1" : undefined
        }
      >
        <ContextMenu>
          <ContextMenuTrigger>
            <SidebarGroupLabel
              type="action"
              label="Direct messages"
              actionLabel="New message"
              actionShortcut="⌘N"
              onAction={onNewMessage}
            />
          </ContextMenuTrigger>
          <ContextMenuContent className="w-50">
            <ContextMenuItem onClick={onNewMessage}>
              New message
              <ContextMenuShortcut>⌘N</ContextMenuShortcut>
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        {content.state === "loading" && <DmMenuSkeleton />}
        {content.state === "error" && (
          // The list's whole place, like No conversations yet (P-243).
          <Empty role="alert" data-slot="conversations-error">
            <EmptyHeader>
              <EmptyTitle>Couldn't load conversations.</EmptyTitle>
            </EmptyHeader>
            <EmptyContent>
              <Button variant="outline" size="sm" onClick={content.onRetry}>
                <RotateCwIcon data-icon="inline-start" />
                Try again
              </Button>
            </EmptyContent>
          </Empty>
        )}
        {content.state === "ready" && (
          <>
            {[content.selfChat, ...content.conversations].map(
              (conversation) => (
                <DmMenuRow
                  key={conversation.id}
                  conversation={conversation}
                  active={conversation.id === selectedId}
                  onSelect={(target) => onSelect?.(conversation.id, target)}
                  onKeep={() => onKeep?.(conversation.id)}
                  onAction={(action) => onAction?.(conversation.id, action)}
                />
              ),
            )}
            {noConversations && (
              <Empty data-slot="no-conversations">
                <EmptyHeader>
                  <EmptyTitle>No conversations yet</EmptyTitle>
                </EmptyHeader>
                <EmptyContent>
                  <Button variant="outline" size="sm" onClick={onNewMessage}>
                    <PlusIcon data-icon="inline-start" />
                    New message
                  </Button>
                </EmptyContent>
              </Empty>
            )}
          </>
        )}
      </SidebarItems>
    </nav>
  );
}

/** 32px: the person's Avatar, users-round for a group DM. */
function DmMenuAvatar({ conversation }: { conversation: DmMenuConversation }) {
  if (conversation.kind === "group-dm" || conversation.person === undefined) {
    return <GroupDmAvatar />;
  }
  return (
    <span className={cn("flex", conversation.deactivated && "opacity-50")}>
      <DmIcon conversation={conversation} size="default" />
    </span>
  );
}

function DmMenuRow({
  conversation,
  active,
  onSelect,
  onKeep,
  onAction,
}: {
  conversation: DmMenuConversation;
  active: boolean;
  onSelect: (target: "default" | "background") => void;
  onKeep: () => void;
  onAction: (action: DmMenuAction) => void;
}) {
  const unreadCount = conversation.unreadCount ?? 0;
  let unreadMark: React.ReactNode;
  if (unreadCount > 0) {
    unreadMark = <UnreadBadge count={unreadCount} emphasized />;
  } else if (conversation.unread) {
    unreadMark = <UnreadDot />;
  }
  const post = conversation.lastPost;

  return (
    <ContextMenu>
      <ContextMenuTrigger data-slot="dm-menu-item" className="w-full">
        <SidebarPreviewItem
          media={<DmMenuAvatar conversation={conversation} />}
          title={conversation.name}
          titleMark={
            conversation.muted && (
              <>
                <BellOffIcon aria-hidden className="size-3.5" />
                <span className="sr-only">Muted</span>
              </>
            )
          }
          titleMuted={conversation.muted || conversation.deactivated}
          time={
            post && (
              <ThreadTimestamp
                label={post.timestamp}
                exact={post.timestampTitle}
                className={cn(post.timestampTitle && "relative")}
                onOpen={onSelect}
              />
            )
          }
          preview={post && previewText(post)}
          trailing={unreadMark}
          active={active}
          onSelect={onSelect}
          onKeep={onKeep}
        />
      </ContextMenuTrigger>
      <ContextMenuContent className="w-50">
        <ContextMenuGroup>
          <OpenMenuItems
            frame="sidebar"
            onOpen={(target) => {
              if (target === "default") onAction("open");
              else if (target !== "drawer")
                onAction(placementMenuActions[target]);
            }}
            onCopyLink={() => onAction("copy-link")}
          />
        </ContextMenuGroup>
        {conversation.kind !== "self" && (
          <>
            <ContextMenuSeparator />
            <ContextMenuGroup>
              <ContextMenuItem onClick={() => onAction("mark-as-read")}>
                <MailOpenIcon aria-hidden />
                Mark as read
              </ContextMenuItem>
              <ContextMenuItem
                onClick={() => onAction(conversation.muted ? "unmute" : "mute")}
              >
                {conversation.muted ? (
                  <BellIcon aria-hidden />
                ) : (
                  <BellOffIcon aria-hidden />
                )}
                {conversation.muted ? "Unmute" : "Mute"}
              </ContextMenuItem>
              <ContextMenuItem onClick={() => onAction("close")}>
                <XIcon aria-hidden />
                Close conversation
              </ContextMenuItem>
            </ContextMenuGroup>
          </>
        )}
        {conversation.kind === "group-dm" && (
          <>
            <ContextMenuSeparator />
            <ContextMenuGroup>
              <ContextMenuItem onClick={() => onAction("conversation-details")}>
                <InfoIcon aria-hidden />
                Conversation details
              </ContextMenuItem>
              <ContextMenuItem onClick={() => onAction("leave")}>
                <LogOutIcon aria-hidden />
                Leave conversation
              </ContextMenuItem>
            </ContextMenuGroup>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** 05 DM-25: the preview, after who wrote it when that isn't the other person. */
function previewText(post: DmLastPost) {
  if (post.byViewer) return `You: ${post.text}`;
  if (post.byAgent) return `${post.byAgent}: ${post.text}`;
  return post.text;
}

/** Three items while the list loads, shaped like the menu items. */
function DmMenuSkeleton() {
  return <SidebarPreviewItemSkeleton label="Loading conversations" />;
}
