import type { ConversationThread } from "@work-system/protocol/conversations";
import { Button } from "@work-system/ui/components/ui/button";
import {
  type ThreadAction,
  ThreadActions,
} from "@work-system/ui/patterns/thread/thread-actions";
import { notifyFailure } from "../../action-failure";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { type PostMember, threadActivities } from "./post-author";
import {
  useDisplayedThreadReactions,
  useThreadReaction,
} from "./thread-reactions";
import { TranscriptAction } from "./transcription/reader";

export function PostedThreadActions({
  thread,
  members,
  viewer,
  reactions,
  showLinks,
  unreadReplies,
  onAction,
}: {
  thread: ConversationThread;
  members?: readonly PostMember[];
  viewer: PostMember;
  reactions: ConversationThread["reactions"];
  showLinks?: boolean;
  unreadReplies?: boolean;
  onAction: (action: ThreadAction) => void;
}) {
  if (thread.deletedAt || thread.type === "activity") return null;
  return (
    <ThreadActions
      {...threadActivities(thread, reactions, members, viewer)}
      unreadReplies={unreadReplies}
      showLinks={showLinks}
      links={thread.linkCounts}
      shares={thread.shareCount}
      isPrivate={thread.isPrivate}
      canShare={!thread.dataReviewDiscussion}
      transcriptAction={
        thread.transcription && (
          <TranscriptAction row={thread} showLinks={showLinks ?? true} />
        )
      }
      onAction={onAction}
    />
  );
}

export function PostedReactionButtons({
  p,
  thread,
  disabled,
}: {
  p: Pick<ScreenProps, "session" | "command">;
  thread: ConversationThread;
  disabled?: boolean;
}) {
  const display = useDisplayedThreadReactions(p);
  const { change } = useThreadReaction(p);
  const toast = useFrameToastManager();
  return display(thread).map((reaction) => {
    const input = {
      threadId: thread.id,
      emoji: reaction.emoji,
      add: !reaction.mine,
    };
    function toggle() {
      change(input, {
        onError: (error) =>
          notifyFailure(toast, "Couldn't update the reaction.", error, toggle),
      });
    }
    return (
      <Button
        key={reaction.emoji}
        variant={reaction.mine ? "default" : "secondary"}
        size="sm"
        disabled={disabled}
        aria-pressed={reaction.mine}
        onClick={toggle}
      >
        {reaction.emoji} {reaction.count}
      </Button>
    );
  });
}
