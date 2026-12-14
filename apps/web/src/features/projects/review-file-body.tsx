import { MarkdownView } from "@work-system/markdown";
import { fileMentionTokens } from "@work-system/markdown/file-mentions";
import {
  type ConversationThread,
  conversationCommands,
} from "@work-system/protocol/conversations";
import type {
  ThreadPerson,
  ThreadSize,
} from "@work-system/ui/patterns/thread/thread-parts";
import type { ScreenProps } from "../../feature";
import { workspaceOrigin } from "../../registered-workspaces";
import { agentBadge } from "../conversations/agent-thread";
import { requestReplyFocus } from "../conversations/composer-focus";
import { threadLocation, usePeople } from "../conversations/data";
import { ParentConversationPost } from "../conversations/parent-conversation-post";
import { PostedConversationBody } from "../conversations/posted-conversation-body";
import { PostedThreadActions } from "../conversations/posted-thread-actions";
import type { Selected } from "../conversations/thread-menu";
import { useDisplayedThreadReactions } from "../conversations/thread-reactions";
import { threadTimestamp } from "../timestamps";
import { useData } from "./data";
import { projectAuthor } from "./github-author";
import { ProjectThreadIssue } from "./thread-issue";

export type ReviewFileScope = Pick<
  ScreenProps,
  "command" | "navigate" | "session"
> & {
  projectId?: string | null;
};

export function ReviewFileBody({
  thread,
  ...scope
}: ReviewFileScope & {
  thread: ConversationThread;
}) {
  const people = usePeople(scope);
  return (
    <PostedConversationBody
      {...scope}
      thread={thread}
      stored={thread}
      members={people.data?.members}
    />
  );
}

export function ReviewParentPosts({
  p,
  person,
  parents,
  projectId,
  issueId,
  size,
  canReact,
  onSelect,
}: {
  p: ScreenProps;
  person: (id: string) => ThreadPerson;
  parents: readonly ConversationThread[];
  projectId?: string | null;
  issueId?: string | null;
  size?: ThreadSize;
  canReact: boolean;
  onSelect: (selection: Selected) => void;
}) {
  const people = usePeople(p);
  const reactions = useDisplayedThreadReactions(p);
  return parents.map((parent) => (
    <ParentConversationPost
      key={parent.id}
      size={size}
      thread={parent}
      author={
        parent.deletedAt ? { name: "Deleted" } : projectAuthor(parent, person)
      }
      withAgent={agentBadge(parent)}
      {...threadTimestamp(parent)}
      status={parent.isPrivate ? "private" : undefined}
      actions={
        <PostedThreadActions
          thread={parent}
          members={people.data?.members}
          viewer={p.session.member}
          reactions={reactions(parent)}
          showLinks={false}
          onAction={(action) => {
            if (action === "reply" || (action === "react" && !canReact)) {
              if (action === "reply") requestReplyFocus(parent.id);
              p.navigate(threadLocation(parent), { element: "thread" });
            } else if (action === "react" || action === "share") {
              onSelect({ thread: parent, operation: action });
            }
          }}
        />
      }
      attachments={
        !parent.deletedAt && (parent.isIssue || parent.id === issueId) ? (
          <ProjectThreadIssue p={p} threadId={parent.id} />
        ) : undefined
      }
    >
      <ReviewFileBody {...p} projectId={projectId} thread={parent} />
    </ParentConversationPost>
  ));
}

// The PR timeline includes inline text, but only thread.get returns its selected files.
export function InlineReviewBody({
  comment,
  ...scope
}: ReviewFileScope & { comment: { threadId: string; body: string } }) {
  if (!fileMentionTokens(comment.body, workspaceOrigin()).length)
    return <MarkdownView source={comment.body} />;
  return <InlineFilePost {...scope} comment={comment} />;
}

function InlineFilePost({
  comment,
  ...scope
}: ReviewFileScope & { comment: { threadId: string; body: string } }) {
  const post = useData(scope, conversationCommands.getThread, {
    threadId: comment.threadId,
  });
  if (post.isError || !post.data) return <span>{comment.body}</span>;
  return <ReviewFileBody {...scope} thread={post.data.thread} />;
}
