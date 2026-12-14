import { Button } from "@work-system/ui/components/ui/button";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { cn } from "@work-system/ui/lib/utils";
import {
  type DmConversation,
  DmIcon,
} from "@work-system/ui/patterns/dm/dm-conversation";
import { FeedEmpty } from "@work-system/ui/patterns/feed/feed-empty";
import { ThreadRowSkeletons } from "@work-system/ui/patterns/feed/thread-row-skeletons";
import { ThreadList } from "@work-system/ui/patterns/thread/thread-list";
import {
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import { RotateCwIcon, TriangleAlertIcon } from "lucide-react";
import type * as React from "react";

export type DmScreenContent =
  | { state: "loading" }
  | { state: "error"; onRetry?: () => void }
  | { state: "empty" }
  | {
      state: "ready";
      /** ThreadRow and DateDivider items, oldest first. */
      threads: React.ReactNode;
      /** Shows the New threads button while newer threads arrived below the visible part (01 L-03). */
      onShowNewThreads?: () => void;
    }
  /** The viewer isn't a participant (05 DM-06, 02 P-09). The header and composer are left out. */
  | { state: "no-access" };

export interface DmScreenProps {
  conversation: DmConversation;
  /** standard in a main tab, compact in a split tab, floating in a floating tab. */
  size?: ThreadSize;
  /** DmTabHeader. */
  header: React.ReactNode;
  content: DmScreenContent;
  /** The Composer, or DmDeactivatedNotice when the other person of a 1:1 DM is deactivated. */
  composer: React.ReactNode;
  className?: string;
}

/**
 * Inside of a DM or self chat tab (05 DM 화면). It is the channel screen with
 * the conversation's own empty state.
 */
export function DmScreen({
  conversation,
  size = "standard",
  header,
  content,
  composer,
  className,
}: DmScreenProps) {
  if (content.state === "no-access") {
    return (
      <div
        data-slot="dm-screen"
        className={cn("flex size-full min-h-0 flex-col", className)}
      >
        <Empty className="min-h-0 flex-1 p-8">
          <EmptyHeader className="max-w-none">
            <EmptyTitle>
              This page doesn't exist or you don't have access.
            </EmptyTitle>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  return (
    <div
      data-slot="dm-screen"
      className={cn("flex size-full min-h-0 flex-col", className)}
    >
      {header}
      {content.state === "ready" && (
        <ThreadList onShowNewThreads={content.onShowNewThreads}>
          {content.threads}
        </ThreadList>
      )}
      {content.state === "loading" && (
        <ThreadList>
          <ThreadRowSkeletons size={size} count={3} />
        </ThreadList>
      )}
      {content.state === "error" && (
        <FeedEmpty
          media={<TriangleAlertIcon />}
          title="Couldn't load threads."
          action={
            <Button variant="outline" onClick={content.onRetry}>
              <RotateCwIcon data-icon="inline-start" />
              Try again
            </Button>
          }
        />
      )}
      {content.state === "empty" && (
        <FeedEmpty
          media={<DmIcon conversation={conversation} size="default" />}
          mediaVariant={conversation.kind === "group-dm" ? "icon" : "default"}
          {...emptyText(conversation)}
        />
      )}
      {composer}
    </div>
  );
}

function emptyText(conversation: DmConversation) {
  if (conversation.kind === "self") {
    return {
      title: "This is your space",
      description:
        "Keep notes, draft threads, or work with your agent. Only you can see it.",
    };
  }
  return {
    title: "No threads yet",
    description: `This is the start of your conversation with ${conversation.name}.`,
  };
}

/** Takes the composer's place when the other person of a 1:1 DM is deactivated (05 DM-14). */
export function DmDeactivatedNotice({
  name,
  size = "standard",
}: {
  /** The person's name without ` (deactivated)`. */
  name: string;
  size?: ThreadSize;
}) {
  return (
    <div
      data-slot="dm-deactivated-notice"
      className={cn(
        "shrink-0 border-t border-border py-4",
        threadPaddingX[size],
      )}
    >
      <p className="rounded-lg bg-muted px-4 py-3 text-center text-sm text-muted-foreground">
        {name} has been deactivated. You can still read this conversation.
      </p>
    </div>
  );
}
