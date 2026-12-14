import { cn } from "@work-system/ui/lib/utils";
import { PersonAvatar } from "@work-system/ui/patterns/pr/person-avatar";
import { PRTimestamp } from "@work-system/ui/patterns/pr/pr-timestamp";
import {
  type ThreadPerson,
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import { LogOutIcon, UserPlusIcon } from "lucide-react";

import type { GroupDmHistory } from "./group-dm-dialogs";

/** A change of a group DM's participants, recorded in its feed (05 DM-19). */
export type ConversationActivity =
  | {
      type: "added";
      actor: ThreadPerson;
      /** Everyone added at once, in the order they were picked. */
      added: ThreadPerson[];
      /**
       * Leave it out for records made since P-216, whose people always see the
       * conversation so far. Records made before P-216 keep the choice they
       * recorded, and their sentence doesn't change (05 DM-19).
       */
      history?: GroupDmHistory;
    }
  | { type: "left"; actor: ThreadPerson };

const listFormat = new Intl.ListFormat("en", {
  style: "long",
  type: "conjunction",
});

/**
 * The sentence of DM-19, `Jinsu Choi added James`. A record made before P-216
 * keeps its ending, `and shared the conversation so far` or `and shared only new messages`.
 */
export function conversationActivityText(activity: ConversationActivity) {
  if (activity.type === "left") {
    return `${activity.actor.name} left`;
  }
  const added = listFormat.format(activity.added.map((person) => person.name));
  const sentence = `${activity.actor.name} added ${added}`;
  if (activity.history === undefined) return sentence;
  return activity.history === "conversation-so-far"
    ? `${sentence} and shared the conversation so far`
    : `${sentence} and shared only new messages`;
}

export interface ConversationActivityRowProps {
  activity: ConversationActivity;
  size?: ThreadSize;
  /** Relative time, for example `2 hours ago`. */
  timestamp: string;
  /** The exact time, shown on hover and focus. */
  timestampTitle?: string;
  className?: string;
}

/**
 * A participant change in a group DM's feed. It has the layout of the activity
 * row of the PR thread (디자인 05 활동 행) and makes no unread count or
 * notification (05 DM-19).
 */
export function ConversationActivityRow({
  activity,
  size = "standard",
  timestamp,
  timestampTitle,
  className,
}: ConversationActivityRowProps) {
  const Icon = activity.type === "added" ? UserPlusIcon : LogOutIcon;
  return (
    <div
      data-slot="activity-row"
      className={cn(
        "flex items-center gap-2.5 py-4",
        threadPaddingX[size],
        className,
      )}
    >
      <div
        data-slot="activity-avatar-column"
        className="flex w-8 shrink-0 justify-center"
      >
        <PersonAvatar person={activity.actor} size="xs" />
      </div>
      <div
        data-slot="activity"
        className="flex min-w-0 items-center gap-2 text-sm"
      >
        <Icon aria-hidden className="size-5 shrink-0" />
        <span className="truncate">{conversationActivityText(activity)}</span>
        <PRTimestamp
          title={timestampTitle}
          className="shrink-0 text-muted-foreground"
        >
          {timestamp}
        </PRTimestamp>
      </div>
    </div>
  );
}
