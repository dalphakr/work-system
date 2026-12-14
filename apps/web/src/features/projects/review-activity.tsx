import type { ConversationThread } from "@work-system/protocol/conversations";
import type { reviewDetails } from "@work-system/protocol/projects";
import { Button } from "@work-system/ui/components/ui/button";
import {
  type ActivityKind,
  ActivityRow,
} from "@work-system/ui/patterns/pr/activity-row";
import { HiddenDataComments } from "@work-system/ui/patterns/pr/data-changes";
import { splitFilePath } from "@work-system/ui/patterns/pr/pr-types";
import { NestedReply } from "@work-system/ui/patterns/thread/nested-reply";
import { ReplyListEmpty } from "@work-system/ui/patterns/thread/reply-list";
import { ThreadActions } from "@work-system/ui/patterns/thread/thread-actions";
import type {
  ThreadPerson,
  ThreadSize,
  ThreadStatus,
} from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { type ReactNode, useRef } from "react";
import type { z } from "zod";
import {
  activityTimestamp,
  editedAfterPublication,
  postTimestamp,
} from "../timestamps";
import { SavedReviewDataComment } from "./data-review-comments";
import { projectAuthor } from "./github-author";
import { type LocatedComment, reviewPosition } from "./review-diff";
import {
  InlineReviewBody,
  ReviewFileBody,
  type ReviewFileScope,
} from "./review-file-body";

type Timeline = z.output<typeof reviewDetails.timeline.output>;
type Activity = Timeline["activities"][number];

export type ReviewRowAction = (
  id: string,
  operation: "react" | "share",
  anchor?: Element,
) => void;

export function inlineReviewReplyLabel(
  path: string,
  line: number,
  count: number,
) {
  const location = `comment on ${path}:${line}`;
  return count
    ? `View ${count} ${count === 1 ? "reply" : "replies"} to ${location}`
    : `Reply to ${location}`;
}

export function ReviewCommentActions({
  id,
  isPrivate,
  replyLabel,
  replyCount = 0,
  canReact,
  canShare = true,
  openThread,
  onAction,
}: {
  id: string;
  isPrivate?: boolean;
  replyLabel?: string;
  replyCount?: number;
  canReact: boolean;
  canShare?: boolean;
  openThread: (id: string) => void;
  onAction: ReviewRowAction;
}) {
  const controls = useRef<HTMLDivElement>(null);
  return (
    <div ref={controls}>
      <ThreadActions
        context="review"
        replies={{ count: replyCount, people: [] }}
        replyLabel={replyLabel}
        reactionHint={canReact ? undefined : "Join the channel to react."}
        canShare={canShare}
        isPrivate={isPrivate}
        onAction={(action) => {
          if (action === "reply") openThread(id);
          else if (action === "react")
            onAction(
              id,
              action,
              controls.current?.querySelector("button") ?? undefined,
            );
          else if (action === "share") onAction(id, action);
        }}
      />
    </div>
  );
}

function describe(
  event: Activity,
  findMember: (login: string) => ThreadPerson | undefined,
): [ActivityKind, string] {
  const count = event.commitCount;
  const commits =
    count == null ? "" : ` with ${count} ${count === 1 ? "commit" : "commits"}`;
  const reviewer =
    event.reviewerProfile?.kind === "team"
      ? event.reviewerProfile.name
      : event.reviewerLogin
        ? (findMember(event.reviewerLogin)?.name ??
          event.reviewerProfile?.name ??
          event.reviewerLogin)
        : "";
  switch (event.kind) {
    case "draft_opened":
      return ["draft-opened", `Draft opened${commits}`];
    case "opened":
      return ["opened", `Opened${commits}`];
    case "open":
    case "ready":
      return ["ready-for-review", "Marked as ready for review"];
    case "draft":
      return ["converted-to-draft", "Converted to draft"];
    case "review_requested":
      return [
        "review-requested",
        reviewer ? `Requested a review from ${reviewer}` : "Requested a review",
      ];
    case "review_request_removed":
      return [
        "review-request-removed",
        reviewer
          ? `Removed the review request for ${reviewer}`
          : "Removed a review request",
      ];
    case "files_merged":
      return ["merged", "Merged on GitHub. Data changes not applied yet"];
    case "merged":
      return ["merged", "Merged"];
    case "closed":
      return ["closed", "Closed"];
    case "reopened":
      return ["reopened", "Reopened"];
    case "force_push":
      return ["force-pushed", "Force-pushed the branch"];
    case "commit":
      return [
        "commit",
        event.commitMessage?.split("\n", 1)[0] ||
          `Pushed commit ${event.headSha.slice(0, 7)}`,
      ];
    default:
      return ["data", event.kind.replaceAll("_", " ")];
  }
}
export function reviewTime(
  value: string,
  edited = false,
  status?: ThreadStatus,
  activity = true,
) {
  return {
    ...(activity
      ? activityTimestamp(value, edited)
      : postTimestamp(value, edited)),
    status,
  };
}

export function ReviewActivity({
  fileScope,
  size,
  canAct,
  onAction,
  timeline,
  threads,
  privateReviews = [],
  person,
  memberProfile,
  findMember,
  head,
  hunkFor,
  openFile,
  openThread,
}: {
  fileScope: ReviewFileScope;
  size: ThreadSize;
  canAct: boolean;
  onAction: ReviewRowAction;
  timeline: Timeline;
  threads: ConversationThread[];
  privateReviews?: { id: string; at: string; row: ReactNode }[];
  person: (id: string) => ThreadPerson;
  memberProfile: (id: string) => ReactNode;
  findMember: (login: string) => ThreadPerson | undefined;
  head: string;
  hunkFor: (comment: Timeline["comments"][number]) => string;
  openFile: (path: string, threadId: string) => void;
  openThread: (id: string) => void;
}) {
  const rows: Array<{ at: string; row: ReactNode }> = [...privateReviews];
  for (const event of timeline.activities) {
    const [kind, label] = describe(event, findMember);
    const github = event.githubActor;
    // A cloud Agent's action shows its alias and Agent badge (P-249, #1997).
    const actor = event.actorCloudAgent
      ? projectAuthor(
          {
            authorId: event.actorId,
            githubAuthor: null,
            authorCloudAgent: event.actorCloudAgent,
            authorAgent: event.actorAgent,
          },
          person,
        )
      : event.actorId
        ? person(event.actorId)
        : github
          ? (findMember(github.login) ?? {
              name: github.login,
              avatarSrc: github.avatarUrl ?? undefined,
            })
          : { name: "Unknown actor" };
    const actorLabel = event.actorCloudAgent
      ? actor.name + " (Agent)"
      : actor.name;
    rows.push({
      at: event.createdAt,
      row: (
        <article
          key={event.id}
          data-activity-id={event.id}
          aria-label={actorLabel}
          title={actorLabel}
        >
          <ActivityRow
            size={size}
            kind={kind}
            actor={actor}
            actorProfile={
              kind === "review-requested" && event.actorId
                ? memberProfile(event.actorId)
                : undefined
            }
            {...activityTimestamp(event.createdAt)}
          >
            {event.byIssueStatus
              ? `${label} by changing the issue status`
              : label}
          </ActivityRow>
        </article>
      ),
    });
  }
  for (const thread of threads) {
    if (
      thread.isPrivate &&
      privateReviews.some((review) => review.id === thread.id)
    )
      continue;
    const review = timeline.reviews.find(
      (review) => review.threadId === thread.id,
    );
    const author = projectAuthor(thread, person);
    const posted = thread.publishedAt ?? thread.createdAt;
    const actions = (
      <ReviewCommentActions
        id={thread.id}
        isPrivate={thread.isPrivate}
        canShare={!thread.deletedAt && !thread.dataReviewDiscussion}
        replyCount={thread.replyCount}
        replyLabel={
          thread.replyCount
            ? `View ${thread.replyCount} ${thread.replyCount === 1 ? "reply" : "replies"}`
            : undefined
        }
        canReact={canAct && !thread.deletedAt}
        openThread={openThread}
        onAction={onAction}
      />
    );
    const body = <ReviewFileBody {...fileScope} thread={thread} />;
    const comments = timeline.comments.filter((c) => c.reviewId === thread.id);
    rows.push({
      at: posted,
      row: (
        <div key={thread.id} data-reply-id={thread.id}>
          <ThreadRow
            size={size}
            author={author}
            {...reviewTime(
              posted,
              editedAfterPublication(thread),
              review?.verdict === "dismissed"
                ? "dismissed"
                : review?.verdict === "approve"
                  ? "approved"
                  : review?.verdict === "request_changes"
                    ? "changes-requested"
                    : undefined,
              !!review,
            )}
            actions={actions}
            nestedReplies={
              comments.length
                ? comments.map((c: LocatedComment, index) => {
                    const position = reviewPosition(c, head);
                    const hunk = c.originalHunk || hunkFor(c);
                    const at = position ?? c;
                    const { name, folder } = splitFilePath(at.path);
                    return (
                      <NestedReply
                        key={c.threadId}
                        size={size}
                        last={index === comments.length - 1}
                        author={
                          c.authorId !== undefined
                            ? projectAuthor(
                                { ...c, authorId: c.authorId },
                                person,
                              )
                            : author
                        }
                        {...reviewTime(
                          c.createdAt ?? posted,
                          false,
                          position === null ? "outdated" : undefined,
                        )}
                        actions={
                          <ReviewCommentActions
                            id={c.threadId}
                            isPrivate={thread.isPrivate}
                            replyCount={c.replyCount}
                            replyLabel={inlineReviewReplyLabel(
                              at.path,
                              at.line,
                              c.replyCount,
                            )}
                            canReact={canAct}
                            openThread={openThread}
                            onAction={onAction}
                          />
                        }
                      >
                        <Button
                          variant="link"
                          size="sm"
                          className="h-auto max-w-full flex-col items-start gap-1 whitespace-normal"
                          disabled={!position}
                          onClick={() =>
                            position && openFile(position.path, c.threadId)
                          }
                        >
                          <span className="flex min-w-0 gap-1">
                            <span className="min-w-0 wrap-anywhere font-medium">
                              {name}
                            </span>
                            <span className="shrink-0">:{at.line}</span>
                          </span>
                          {folder && (
                            <span className="font-mono text-xs break-all text-muted-foreground">
                              {folder}
                            </span>
                          )}
                        </Button>
                        {hunk && (
                          <pre className="overflow-x-auto rounded-md bg-muted p-2 text-sm">
                            <code>{hunk}</code>
                          </pre>
                        )}
                        <InlineReviewBody {...fileScope} comment={c} />
                      </NestedReply>
                    );
                  })
                : undefined
            }
          >
            {body}
            {timeline.dataComments
              ?.filter((comment) => comment.reviewId === thread.id)
              .map((comment, i) => (
                <SavedReviewDataComment
                  key={comment.threadId ?? i}
                  comment={comment}
                />
              ))}
            {timeline.hiddenDataComments
              ?.filter((hidden) => hidden.reviewId === thread.id)
              .map((hidden) => (
                <HiddenDataComments
                  key={hidden.reviewId}
                  count={hidden.count}
                />
              ))}
          </ThreadRow>
        </div>
      ),
    });
  }
  if (!rows.length) return <ReplyListEmpty>No comments yet</ReplyListEmpty>;
  return rows
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map((item) => item.row);
}
