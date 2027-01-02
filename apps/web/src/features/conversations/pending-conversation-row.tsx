import { Button } from "@work-system/ui/components/ui/button";
import {
  ThreadActions,
  type ThreadActionsContext,
} from "@work-system/ui/patterns/thread/thread-actions";
import type {
  ThreadPerson,
  ThreadSize,
} from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { RotateCwIcon } from "lucide-react";
import type { ScreenProps } from "../../feature";
import { postTimestamp, timelineTimestamp } from "../timestamps";
import type { LocalPost } from "./local-posts";
import type { postAuthor } from "./post-author";
import { PostedConversationBody } from "./posted-conversation-body";

export function PendingConversationRow({
  post,
  author,
  members,
  size,
  grouped,
  context,
  projectId,
  parentPrivate,
  onRetry,
  onDelete,
  ...access
}: Pick<ScreenProps, "session" | "command" | "navigate"> & {
  post: LocalPost;
  author: ThreadPerson;
  members?: Parameters<typeof postAuthor>[1];
  size?: ThreadSize;
  grouped: boolean;
  context: ThreadActionsContext;
  projectId: string | null;
  parentPrivate: boolean;
  onRetry: () => void;
  onDelete: () => void;
}) {
  const isPrivate = post.visibility === "private";
  const failed = post.state === "failed";
  return (
    <ThreadRow
      size={size}
      author={author}
      {...(grouped
        ? timelineTimestamp(post)
        : postTimestamp(post.createdAt, false, size))}
      status={isPrivate && !parentPrivate ? "private" : undefined}
      sending={!failed}
      collapseLongBody
      actions={
        <>
          <fieldset disabled className="min-w-0">
            <ThreadActions
              context={context}
              isPrivate={isPrivate}
              showLinks={!!projectId}
            />
          </fieldset>
          {failed && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span role="alert">
                Couldn't send.
                {post.error && post.error !== "Couldn't send." && (
                  <> {post.error}</>
                )}
              </span>
              <Button size="sm" variant="ghost" onClick={onRetry}>
                <RotateCwIcon data-icon="inline-start" />
                Try again
              </Button>
              <Button size="sm" variant="ghost" onClick={onDelete}>
                Delete
              </Button>
            </div>
          )}
        </>
      }
    >
      <PostedConversationBody
        {...access}
        draft={post}
        projectId={projectId}
        members={members}
      />
    </ThreadRow>
  );
}
