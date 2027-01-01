import type { ConversationThread } from "@work-system/protocol/conversations";
import { SharedThreadCard } from "@work-system/ui/patterns/thread/shared-thread-card";
import { type ComponentProps, type ReactNode, useMemo } from "react";
import type { ScreenProps } from "../../feature";
import { InstalledAnswerWidget } from "../plugins/installed-answer-widget";
import { postTimestamp } from "../timestamps";
import { AgentRootBodySkeleton, agentRootBodyPending } from "./agent-root-body";
import { ConversationMarkdown } from "./file-mentions";
import type { LocalPost } from "./local-posts";
import { memberMentionResolver } from "./markdown-helpers";
import { postAuthor } from "./post-author";
import { isRecordingPlaceholder } from "./transcription/posts-title";

type Access = Pick<ScreenProps, "command" | "navigate" | "session">;
type ShareSource = { shareSourceKind?: "pull-request" | "thread" };
type Members = Parameters<typeof postAuthor>[1];

export function PostedThreadShare({
  thread,
  members,
  shareSourceKind = "thread",
  ...access
}: Access & ShareSource & { thread: ConversationThread; members?: Members }) {
  if (!thread.shared || thread.deletedAt) return null;
  const source = thread.source;
  if (!source)
    return (
      <SharedThreadCard
        status={thread.sourceDeleted ? "deleted" : "no-access"}
      />
    );
  return (
    <SharedThreadCard
      status="available"
      author={postAuthor(source, members, access.session.member)}
      withAgent={
        !source.authorCloudAgent && (source.authorAgent?.trim() || false)
      }
      location={source.location}
      {...postTimestamp(source.postedAt)}
      onOpen={() =>
        access.navigate(
          { kind: shareSourceKind, id: source.id },
          { element: "thread" },
        )
      }
    >
      {isRecordingPlaceholder(source) ? null : source.transcription ? (
        <span className="whitespace-pre-wrap wrap-anywhere">{source.body}</span>
      ) : (
        <ConversationMarkdown
          {...access}
          sourceChannelId={source.channelId}
          fromPostId={source.id}
          attachmentStates={source.attachmentStates}
          source={source.body}
          resolveMemberMention={memberMentionResolver(
            members,
            access.session.member,
          )}
        />
      )}
    </SharedThreadCard>
  );
}

type MarkdownOptions = Pick<
  ComponentProps<typeof ConversationMarkdown>,
  | "projectId"
  | "retainedSelection"
  | "onToggleTaskCheckbox"
  | "taskCheckboxesDisabled"
>;

type BodySource =
  | { thread: ConversationThread; stored?: ConversationThread; draft?: never }
  | {
      draft: Pick<
        LocalPost,
        "body" | "channelId" | "file_mentions" | "teamMentions"
      >;
      thread?: never;
      stored?: never;
    };

/** Resolve a visible post or an outgoing draft using the same Markdown body. */
export function PostedConversationBody({
  thread,
  stored,
  draft,
  members,
  prefix,
  preview = false,
  shareSourceKind,
  ...props
}: Access &
  MarkdownOptions &
  BodySource &
  ShareSource & {
    members?: Members;
    prefix?: ReactNode;
    preview?: boolean;
  }) {
  const { session, projectId } = props;
  const resolveMemberMention = useMemo(
    () => memberMentionResolver(members, session.member),
    [members, session.member],
  );
  const source = draft ?? thread;
  if (!source) return null;
  if (thread?.deletedAt) return "This thread was deleted.";
  if (thread && isRecordingPlaceholder(thread)) return prefix ?? null;
  // Recognized speech is text, never executable Markdown, a mention or a query.
  if (thread?.transcription)
    return (
      <>
        {prefix}
        <span
          className={
            thread.transcription.status === "ready"
              ? "whitespace-pre-wrap wrap-anywhere"
              : "whitespace-pre-wrap wrap-anywhere font-medium"
          }
        >
          {thread.body}
        </span>
      </>
    );
  const published =
    stored &&
    stored.id === thread?.id &&
    !stored.deletedAt &&
    stored.body === source.body
      ? stored
      : undefined;
  const agentKind = thread?.agentPostKind;
  const widgetPostId =
    published &&
    source.body.includes("ws_widget") &&
    (agentKind === "answer" ||
      (projectId &&
        published.type === "thread" &&
        !published.parentThreadId &&
        !agentKind))
      ? published.id
      : undefined;
  return (
    <>
      {prefix}
      {thread && agentRootBodyPending(thread) ? (
        <AgentRootBodySkeleton />
      ) : (
        <ConversationMarkdown
          {...props}
          source={source.body}
          sourceChannelId={source.channelId}
          fromPostId={published?.id}
          attachmentStates={published?.attachmentStates}
          fileMentionThreadId={
            agentKind === "answer" ? undefined : published?.id
          }
          documentQueryPostId={agentKind ? undefined : published?.id}
          fileMentions={published?.file_mentions ?? source.file_mentions}
          teamMentions={(published ?? source).teamMentions}
          pendingPost={!!draft}
          resolveMemberMention={resolveMemberMention}
          requireSelectedFiles={agentKind === "answer"}
          preferLocalOriginal={
            thread?.authorId === session.member.id && !!agentKind
          }
          renderWidget={
            widgetPostId
              ? (markdown) => (
                  <div className="pointer-events-auto">
                    <InstalledAnswerWidget
                      session={session}
                      answerId={widgetPostId}
                      markdown={markdown}
                    />
                  </div>
                )
              : undefined
          }
        />
      )}
      {thread && !preview && (
        <PostedThreadShare
          {...props}
          thread={published ?? thread}
          shareSourceKind={shareSourceKind}
          members={members}
        />
      )}
    </>
  );
}
