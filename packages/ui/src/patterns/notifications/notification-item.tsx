import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
} from "@work-system/ui/components/ui/context-menu";
import type { IssueSummary } from "@work-system/ui/patterns/issue/issue-types";
import type { ThreadPerson } from "@work-system/ui/patterns/thread/thread-parts";
import {
  type OpenMenuFrame,
  OpenMenuItems,
  type OpenMenuTarget,
} from "@work-system/ui/shell/open-menu-items";
import {
  BellOffIcon,
  BookmarkIcon,
  MailIcon,
  MailOpenIcon,
} from "lucide-react";
import type * as React from "react";

/** What happened, by notification type (05 NT-02). Locations use the location text of 05 용어. */
export type NotificationEvent =
  | {
      type: "mention";
      location: string;
      /**
       * A GitHub team mention (05 NT-18): the organization login and the team slug.
       * Leave it out for a direct mention, which wins when the post has both (NT-03).
       */
      team?: { organization: string; slug: string };
    }
  /** A group DM has its location. A 1:1 DM has none. */
  | { type: "dm"; location?: string }
  | {
      type: "pr_reviewed";
      result: "approved" | "changes_requested" | "commented";
    }
  | { type: "review_requested" }
  /** `pullRequestFor`: the reply is a PR thread for this Issue ID. */
  | { type: "reply"; pullRequestFor?: string }
  | { type: "issue_assigned"; issueId: string }
  | {
      type: "pr_activity";
      activity:
        | "opened"
        | "draft_opened"
        | "ready_for_review"
        | "converted_to_draft"
        | "pushed"
        | "force_pushed"
        | "data_updated"
        | "review_requested"
        | "review_request_removed"
        | "files_merged"
        | "merged"
        | "closed"
        | "reopened";
      /** Commits of one push. */
      commits?: number;
      /** Whose review was requested or removed. */
      reviewer?: string;
    }
  | { type: "thread_activity"; pullRequestFor?: string }
  | { type: "issue_status_changed"; issueId: string; status: string }
  | { type: "channel_thread"; location: string }
  /** The actor is the Agent. A waiting notification identifies the latest pending request (04 3-14). */
  | {
      type: "agent_run";
      state: "completed" | "waiting_approval" | "waiting_input" | "failed";
    }
  /** `others`: how many more people reacted besides the actor. */
  | { type: "reaction"; emoji: string; others?: number }
  | { type: "share"; location: string };

const reviewResults = {
  approved: "approved your pull request",
  changes_requested: "requested changes on your pull request",
  commented: "commented on your pull request",
};

const pullRequestActivities = {
  opened: "opened a pull request",
  draft_opened: "opened a draft pull request",
  ready_for_review: "marked a pull request as ready for review",
  converted_to_draft: "converted a pull request to draft",
  force_pushed: "force-pushed the branch",
  data_updated: "updated data in the pull request",
  files_merged: "merged on GitHub. Data changes not applied yet",
  merged: "merged a pull request",
  closed: "closed a pull request",
  reopened: "reopened a pull request",
};

const agentRunStates = {
  completed: "finished",
  waiting_approval: "needs your approval",
  waiting_input: "needs your answer",
  failed: "failed",
};

/** The sentence after the actor's name (05 Notifications 화면). */
export function notificationSentence(event: NotificationEvent) {
  switch (event.type) {
    case "mention":
      return event.team
        ? `mentioned @${event.team.organization}/${event.team.slug} in ${event.location}`
        : `mentioned you in ${event.location}`;
    case "dm":
      return event.location
        ? `posted in ${event.location}`
        : "sent you a message";
    case "pr_reviewed":
      return reviewResults[event.result];
    case "review_requested":
      return "requested your review";
    case "reply":
      return event.pullRequestFor
        ? `opened a pull request for ${event.pullRequestFor}`
        : "replied to your thread";
    case "issue_assigned":
      return `assigned ${event.issueId} to you`;
    case "pr_activity":
      if (event.activity === "pushed") {
        const commits = event.commits ?? 1;
        return `pushed ${commits} ${commits === 1 ? "commit" : "commits"}`;
      }
      if (event.activity === "review_requested")
        return event.reviewer
          ? `requested a review from ${event.reviewer}`
          : "requested a review";
      if (event.activity === "review_request_removed")
        return event.reviewer
          ? `removed the review request for ${event.reviewer}`
          : "removed a review request";
      return pullRequestActivities[event.activity];
    case "thread_activity":
      return event.pullRequestFor
        ? `opened a pull request for ${event.pullRequestFor}`
        : "replied in a thread you follow";
    case "issue_status_changed":
      return `changed ${event.issueId} to ${event.status}`;
    case "channel_thread":
      return `posted in ${event.location}`;
    case "agent_run":
      return agentRunStates[event.state];
    case "reaction":
      return event.others
        ? `and ${event.others} others reacted to your thread`
        : `reacted ${event.emoji} to your thread`;
    case "share":
      return `shared your thread to ${event.location}`;
  }
}

/** Types whose right-click menu has Unfollow thread (05 Notifications 화면). */
const unfollowableTypes: ReadonlySet<NotificationEvent["type"]> = new Set([
  "reply",
  "thread_activity",
  "pr_activity",
  "issue_status_changed",
]);

/** U toggles read and A saves for later while a notification has focus. */
export function handleNotificationShortcut(
  keyEvent: React.KeyboardEvent<HTMLElement>,
  {
    read,
    onReadChange,
    onSaveForLater,
  }: Pick<NotificationActions, "read" | "onReadChange" | "onSaveForLater">,
) {
  if (keyEvent.metaKey || keyEvent.ctrlKey || keyEvent.altKey) return;
  if (keyEvent.key === "u") {
    keyEvent.preventDefault();
    onReadChange?.(!read);
  } else if (keyEvent.key === "a") {
    keyEvent.preventDefault();
    onSaveForLater?.();
  }
}

/** The right-click menu of a notification: the open items of 02 S-91, then its own items. */
export function NotificationContextMenuContent({
  type,
  read = false,
  frame,
  onOpen,
  onCopyLink,
  onReadChange,
  onUnfollow,
  onSaveForLater,
}: NotificationActions & {
  type: NotificationEvent["type"];
  frame: OpenMenuFrame;
}) {
  return (
    <ContextMenuContent className="w-56">
      <OpenMenuItems frame={frame} onOpen={onOpen} onCopyLink={onCopyLink} />
      <ContextMenuSeparator />
      <ContextMenuItem onClick={() => onReadChange?.(!read)}>
        {read ? <MailIcon aria-hidden /> : <MailOpenIcon aria-hidden />}
        {read ? "Mark as unread" : "Mark as read"}
        <ContextMenuShortcut>U</ContextMenuShortcut>
      </ContextMenuItem>
      {unfollowableTypes.has(type) && (
        <ContextMenuItem onClick={onUnfollow}>
          <BellOffIcon aria-hidden />
          Unfollow thread
        </ContextMenuItem>
      )}
      <ContextMenuItem onClick={onSaveForLater}>
        <BookmarkIcon aria-hidden />
        Save for later
        <ContextMenuShortcut>A</ContextMenuShortcut>
      </ContextMenuItem>
    </ContextMenuContent>
  );
}

/** The read state and the handlers of one notification, which the list binds to its id. */
interface NotificationActions {
  read?: boolean;
  /** Click, Enter, and the open items of the right-click menu. Opening marks it read. */
  onOpen?: (target: OpenMenuTarget) => void;
  onCopyLink?: () => void;
  /** Mark as read or Mark as unread, also U. */
  onReadChange?: (read: boolean) => void;
  onUnfollow?: () => void;
  /** Save for later, also A. */
  onSaveForLater?: () => void;
}

/** One notification of the sidebar's notification list (05 P-185). */
export type NotificationItem = {
  id: string;
  /** The person, GitHub account, or Agent (`isAgent`) who acted. */
  actor: ThreadPerson;
  /**
   * The actor wrote the post with a local Agent (05 NT-04). Adds the bot badge. Pass the
   * Agent's name to show it in the avatar's Tooltip (04 3-1).
   */
  withAgent?: boolean | string;
  event: NotificationEvent;
  /** Short relative time, such as `10m` (06 사이드바 목록 표기). */
  timestamp: string;
  /** The full date and local time of the same event, from formatExactDateTime. */
  timestampTitle?: string;
  read?: boolean;
  /**
   * The body of the thread the notification points to, cut to two lines, or
   * the PR title of `pr_activity`, cut to one line.
   */
  excerpt?: React.ReactNode;
  /** Something below the body when the notification has no `issue`. */
  attachment?: React.ReactNode;
  /**
   * The Issue the notification points to. The sidebar's notification list shows it as one
   * line with its status, ID, and title, in place of `attachment`, which needs a wide row.
   */
  issue?: Pick<IssueSummary, "id" | "title" | "status" | "pullRequest">;
  /**
   * The first line of the original post of the thread an `agent_run` belongs to, as plain text.
   * The sidebar's notification list shows it under the sentence when the run isn't under an
   * Issue thread, which sets `issue` instead (05 P-207).
   */
  threadFirstLine?: string;
};
