import { Avatar, AvatarFallback } from "@work-system/ui/components/ui/avatar";
import { Button } from "@work-system/ui/components/ui/button";
import { ButtonGroup } from "@work-system/ui/components/ui/button-group";
import { cn } from "@work-system/ui/lib/utils";
import {
  GitMergeIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  ListTodoIcon,
  MessageCircleIcon,
  SendIcon,
  SmilePlusIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { DescribedTooltip } from "./described-tooltip";
import {
  DisabledHint,
  privateThreadShareHint,
  type ThreadPerson,
  ThreadStackAvatar,
} from "./thread-parts";

/**
 * Where the row sits. It decides how reactions and replies are drawn.
 * Channel and thread posts share the same activity controls.
 * Compact PR review comments keep their icon actions.
 */
export type ThreadActionsContext = "channel" | "thread" | "review";

export type ThreadAction =
  | "react"
  | "reply"
  | "share"
  | "issues"
  | "draft-pull-requests"
  | "open-pull-requests"
  | "merged-pull-requests";

export interface ThreadActivity {
  count: number;
  /** Most recent people first. The row shows up to three repliers. */
  people: ThreadPerson[];
  /** Emoji groups in first-reaction order. */
  emojis?: readonly string[];
}

export interface ThreadReplyActivity extends ThreadActivity {
  /** The channel feed has both Extra Small (20px) and Small (24px) replier groups. */
  avatarSize?: "xs" | "sm";
}

/** Issues and pull requests linked to the thread. */
export interface ThreadLinkCounts {
  issues: number;
  draftPullRequests: number;
  openPullRequests: number;
  mergedPullRequests: number;
}

export interface ThreadActionsProps {
  context?: ThreadActionsContext;
  replyOnly?: boolean;
  reactions?: ThreadActivity;
  reactionHint?: string;
  replyLabel?: string;
  replies?: ThreadReplyActivity;
  /**
   * Unread replies below the thread (01 R-07), or an unread notification in
   * its branch (v0.1 05 UR-05). Only the reply button changes.
   */
  unreadReplies?: boolean;
  shares?: number;
  /**
   * The share button opens the share Dialog. False for a Private or deleted
   * thread, which can't be shared.
   */
  canShare?: boolean;
  /** The actual post visibility, including replies whose Private badge is omitted (T-08). */
  isPrivate?: boolean;
  /** The Tooltip of the share button while it is off, such as `Make this thread public to share it.` (01 T-45). */
  shareHint?: string;
  transcriptAction?: ReactNode;
  links?: ThreadLinkCounts;
  /**
   * False in DMs and the self chat, which can't hold Issues or pull requests
   * (v0.1 05 DM-10). The Issue and pull request buttons are then left out.
   */
  showLinks?: boolean;
  onAction?: (action: ThreadAction) => void;
  className?: string;
}

const noActivity: ThreadActivity = { count: 0, people: [] };

const noLinks: ThreadLinkCounts = {
  issues: 0,
  draftPullRequests: 0,
  openPullRequests: 0,
  mergedPullRequests: 0,
};

/**
 * The share action shows the count once a thread has been shared.
 * Linked pull requests keep their group even when there are no issues.
 */
export function ThreadActions({
  context = "thread",
  replyOnly = false,
  reactions = noActivity,
  reactionHint,
  replyLabel,
  replies = noActivity,
  unreadReplies = false,
  shares = 0,
  canShare = true,
  isPrivate = false,
  shareHint,
  transcriptAction,
  links = noLinks,
  showLinks = true,
  onAction,
  className,
}: ThreadActionsProps) {
  const counted = context !== "review" && replies.count > 0;
  const showsRepliers = counted && replies.people.length > 0;
  const replyName = counted
    ? `${replies.count} ${replies.count === 1 ? "reply" : "replies"}${unreadReplies ? ", unread" : ""}`
    : `${replyLabel ?? "Reply"}${unreadReplies ? ", unread replies" : ""}`;
  const replyGraphic = showsRepliers ? (
    <ReplierStack people={replies.people} size={replies.avatarSize} />
  ) : (
    <MessageCircleIcon />
  );
  const emojis = reactions.emojis ?? [];
  const replyHeight =
    showsRepliers && replies.avatarSize === "sm" ? "h-8" : "h-7";
  const shareDisabled = isPrivate || !canShare;
  const shareDescription = isPrivate ? privateThreadShareHint : shareHint;

  return (
    <div
      data-slot="thread-actions"
      className={cn("flex flex-wrap items-start gap-2", className)}
    >
      {!replyOnly && (
        <DisabledHint hint={reactionHint}>
          {reactions.count > 0 && context !== "review" ? (
            <Button
              variant="ghost"
              size="sm"
              aria-label={`${reactions.count} ${reactions.count === 1 ? "reaction" : "reactions"}`}
              disabled={Boolean(reactionHint)}
              focusableWhenDisabled={Boolean(reactionHint)}
              onClick={reactionHint ? undefined : () => onAction?.("react")}
            >
              {emojis.length ? (
                <ReactionStack emojis={emojis} />
              ) : (
                <SmilePlusIcon />
              )}
              {reactions.count}
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Add reaction"
              disabled={Boolean(reactionHint)}
              focusableWhenDisabled={Boolean(reactionHint)}
              onClick={reactionHint ? undefined : () => onAction?.("react")}
            >
              <SmilePlusIcon />
            </Button>
          )}
        </DisabledHint>
      )}

      <DescribedTooltip title={unreadReplies ? "Unread replies" : undefined}>
        <Button
          variant="ghost"
          size={counted ? "sm" : "icon-sm"}
          aria-label={replyName}
          className={counted ? replyHeight : undefined}
          onClick={() => onAction?.("reply")}
        >
          {unreadReplies ? (
            <span className="relative inline-flex shrink-0">
              {replyGraphic}
              <span
                aria-hidden
                data-slot="unread-replies"
                className="pointer-events-none absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-primary"
              />
            </span>
          ) : (
            replyGraphic
          )}
          {counted && replies.count}
        </Button>
      </DescribedTooltip>

      {!replyOnly && (
        <DisabledHint hint={shareDisabled ? shareDescription : undefined}>
          <Button
            variant="ghost"
            size={context === "review" || shares === 0 ? "icon-sm" : "sm"}
            aria-label={
              context === "review"
                ? "Share"
                : `Share, ${shares} ${shares === 1 ? "share" : "shares"}`
            }
            disabled={shareDisabled}
            focusableWhenDisabled={Boolean(shareDescription)}
            className="aria-disabled:opacity-50"
            onClick={shareDisabled ? undefined : () => onAction?.("share")}
          >
            <SendIcon />
            {context !== "review" && shares > 0 && shares}
          </Button>
        </DisabledHint>
      )}

      {!replyOnly && context !== "review" && transcriptAction}
      {replyOnly || context === "review" || !showLinks ? null : (
        <LinkButtons links={links} onAction={onAction} />
      )}
    </div>
  );
}

/** Up to three overlapping reaction emojis, as in the site thread pattern. */
function ReactionStack({ emojis }: { emojis: readonly string[] }) {
  return (
    <span data-slot="reaction-stack" aria-hidden className="flex -space-x-1">
      {emojis.slice(0, 3).map((emoji) => (
        <Avatar
          key={emoji}
          size="xs"
          className="overflow-hidden border border-background after:hidden"
        >
          <AvatarFallback>{emoji}</AvatarFallback>
        </Avatar>
      ))}
    </span>
  );
}

/** Avatar Group of up to three repliers. */
function ReplierStack({
  people,
  size,
}: {
  people: ThreadPerson[];
  size?: ThreadReplyActivity["avatarSize"];
}) {
  return (
    <span data-slot="replier-stack" className="flex -space-x-2">
      {people.slice(0, 3).map((person) => (
        <ThreadStackAvatar
          key={person.id ?? person.name}
          person={person}
          size={size}
        />
      ))}
    </span>
  );
}

function LinkButtons({
  links,
  onAction,
}: {
  links: ThreadLinkCounts;
  onAction?: (action: ThreadAction) => void;
}) {
  const pullRequestCount =
    links.draftPullRequests + links.openPullRequests + links.mergedPullRequests;

  const issueButton = links.issues > 0 && (
    <Button
      variant="outline"
      size="sm"
      aria-label={`${links.issues} ${links.issues === 1 ? "issue" : "issues"}`}
      onClick={() => onAction?.("issues")}
    >
      <ListTodoIcon />
      {links.issues}
    </Button>
  );

  if (pullRequestCount === 0) {
    return issueButton;
  }

  return (
    <ButtonGroup data-slot="thread-links">
      {issueButton}
      <Button
        variant="outline"
        size="sm"
        aria-label={`${links.draftPullRequests} draft pull requests`}
        onClick={() => onAction?.("draft-pull-requests")}
      >
        <GitPullRequestDraftIcon />
        {links.draftPullRequests}
      </Button>
      <Button
        variant="outline"
        size="sm"
        aria-label={`${links.openPullRequests} open pull requests`}
        onClick={() => onAction?.("open-pull-requests")}
      >
        <GitPullRequestIcon />
        {links.openPullRequests}
      </Button>
      <Button
        variant="outline"
        size="sm"
        aria-label={`${links.mergedPullRequests} merged pull requests`}
        onClick={() => onAction?.("merged-pull-requests")}
      >
        <GitMergeIcon />
        {links.mergedPullRequests}
      </Button>
    </ButtonGroup>
  );
}
