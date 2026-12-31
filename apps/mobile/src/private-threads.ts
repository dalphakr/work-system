import { agentRunCommands } from "@work-system/protocol/agent-runs";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import {
  type Issue,
  issueCommands,
  privateReviewCommands,
} from "@work-system/protocol/projects";
import type { Channel, CommandOutput, Session, Thread, Workspace } from "./api";
import type { Draft } from "./drafts";

type Author = Pick<Thread, "isPrivate" | "authorId">;
type Detail = CommandOutput<typeof c.getThread>;

// The server applies current permissions before pagination and counts.
// Don't reuse a private projection for another signed-in member.
export function visibleTo(post: Author, memberId: string) {
  return !post.isPrivate || (!!memberId && post.authorId === memberId);
}

export function readableBranch(detail: Detail, memberId: string) {
  return (
    visibleTo(detail.thread, memberId) &&
    detail.ancestors.every(
      (row) =>
        row.channelId === detail.thread.channelId &&
        visibleTo(row, memberId) &&
        (!row.isPrivate || detail.thread.isPrivate),
    )
  );
}

// A public parent's count is viewer-scoped and covers all direct pages.
// The publication preview's privateReplyCount instead covers descendants
// at every depth and must never be used for the disclosure.
export function privateReplies(
  detail: Detail,
  rows: readonly Thread[],
  memberId: string,
) {
  const parent = detail.thread;
  const direct = rows.filter(
    (row) =>
      row.parentThreadId === parent.id &&
      row.channelId === parent.channelId &&
      visibleTo(row, memberId) &&
      (!parent.isPrivate || row.isPrivate),
  );
  const loaded = parent.isPrivate
    ? 0
    : direct.filter((row) => row.isPrivate).length;
  return {
    direct,
    loaded,
    count: parent.isPrivate
      ? 0
      : Math.max(loaded, detail.visiblePrivateDirectReplies ?? 0),
  };
}

// A reply started under a private parent remains private even if the
// parent is published from another device during editing or suspension.
export function restrictDraft(value: Draft, inherited: boolean): Draft {
  if (!inherited && !value.isPrivate) return value;
  if (value.isPrivate && !value.mirror) return value;
  return { ...value, isPrivate: true, mirror: false };
}

export function mayPublish(post: Thread, memberId: string) {
  return (
    post.isPrivate &&
    post.authorId === memberId &&
    !post.transcription &&
    !post.deletedAt &&
    post.type === "thread" &&
    !post.dataReviewDiscussion
  );
}

// Only the member's active remote run state is needed. There is no local
// execution path on phones and no need for the journal or recent prompts.
export async function publicationRunning(
  api: Pick<Workspace, "call">,
  post: Thread,
  signal: AbortSignal,
) {
  if (!post.agentPostKind || !post.isPrivate) return false;
  const { runs } = await api.call(
    agentRunCommands.list,
    { state: "active" },
    signal,
  );
  return runs.some(
    (run) => run.threadId === post.id || run.answerId === post.id,
  );
}

export function includesPrivatePull(post: Thread) {
  const links = post.linkCounts;
  // All descendants of a private parent are private, including PRs
  // which would be created ready for review instead of as drafts.
  return (
    post.isPrivate &&
    !!links &&
    (links.draftPullRequests > 0 || links.openPullRequests > 0)
  );
}

export class PrivatePullRequired extends Error {
  constructor() {
    super(
      "A private pull request needs to be published with its changes on desktop first.",
    );
  }
}
export type Publication = {
  scope: "thread_only" | "with_replies";
  includeWorkLogs: boolean;
};

export class PublicationChanged extends Error {
  constructor() {
    super("This thread changed. Reopen it and check what will become public.");
  }
}

export function parentIsPrivate(detail: Detail) {
  const parent = detail.thread.parentThreadId;
  return (
    !!parent &&
    !detail.ancestors.some((row) => row.id === parent && !row.isPrivate)
  );
}

export async function publicationDetails(
  api: Pick<Workspace, "call">,
  thread: Thread,
  memberId: string,
  signal: AbortSignal,
) {
  const detail = await api.call(
    c.getThread,
    { threadId: thread.id, includePublicationRevision: true },
    signal,
  );
  if (
    !readableBranch(detail, memberId) ||
    !detail.thread.isPrivate ||
    detail.thread.id !== thread.id ||
    detail.thread.type !== thread.type ||
    detail.thread.channelId !== thread.channelId ||
    detail.thread.deletedAt
  )
    throw new PublicationChanged();
  const issueId = detail.thread.isIssue
    ? thread.id
    : detail.ancestors.find(
        (row) =>
          row.isIssue &&
          row.id === detail.thread.parentThreadId &&
          thread.type === "pr",
      )?.id;
  // thread.publish can submit a desktop review attached to an ordinary
  // private reply. Keep that separate from publishing a note below a PR.
  const pull = detail.ancestors.find(
    (row) =>
      row.type === "pr" && row.id === thread.parentThreadId && !row.isPrivate,
  );
  const [issue, running, drafts] = await Promise.all([
    issueId
      ? api.call(issueCommands.get, { threadId: issueId }, signal)
      : undefined,
    publicationRunning(api, detail.thread, signal),
    pull
      ? api.call(privateReviewCommands.list, { pullId: pull.id }, signal)
      : undefined,
  ]);
  const review =
    !!detail.inlineReviewDiscussion ||
    !!drafts?.reviews.some((row) => row.id === thread.id);
  return { detail, issue, running, review };
}

// A sheet is a snapshot. Recheck authorship, channel, ancestry, the
// selected scope and the message revision after the confirmation tap.
export async function publishPrivate(
  api: Pick<Workspace, "call">,
  me: Session,
  preview: Detail,
  channel: Channel,
  choice: Publication,
  signal: AbortSignal,
  issue?: Issue,
) {
  const { thread } = preview;
  const threadId = thread.id;
  const memberId = me.member.id;
  const check = (detail: Detail) => {
    if (
      !readableBranch(detail, memberId) ||
      !mayPublish(detail.thread, memberId) ||
      detail.thread.id !== threadId ||
      detail.thread.channelId !== channel.id ||
      !channel.canPost ||
      channel.archived ||
      detail.thread.parentThreadId !== thread.parentThreadId
    )
      throw new PublicationChanged();
    if (parentIsPrivate(detail))
      throw Error("Make the parent thread public first.");
  };
  check(preview);
  const {
    detail: latest,
    issue: current,
    running,
    review,
  } = await publicationDetails(api, thread, memberId, signal);
  check(latest);
  if (
    review ||
    (latest.thread.agentPostKind === "thread" && !latest.thread.body.trim())
  )
    throw new PublicationChanged();
  if (choice.scope === "with_replies" && includesPrivatePull(latest.thread))
    throw new PrivatePullRequired();
  if (choice.scope === "with_replies" && running)
    throw Error("Wait for the agent to finish.");
  if (
    preview.publicationRevision?.[choice.scope] !==
      latest.publicationRevision?.[choice.scope] ||
    latest.thread.isIssue !== thread.isIssue ||
    current?.threadId !== issue?.threadId ||
    current?.assigneeId !== issue?.assigneeId ||
    current?.title !== issue?.title ||
    latest.thread.body !== thread.body ||
    latest.thread.editedAt !== thread.editedAt ||
    latest.thread.agentPostKind !== thread.agentPostKind ||
    (choice.scope === "with_replies" &&
      (!preview.privateReplyCount ||
        latest.privateReplyCount !== preview.privateReplyCount))
  )
    throw new PublicationChanged();
  try {
    return await api.call(
      c.publishThread,
      {
        threadId,
        expectedMemberId: memberId,
        expectedWorkspaceId: me.workspace.id,
        scope: choice.scope,
        ...(latest.publicationRevision && {
          expectedPublicationRevision: latest.publicationRevision[choice.scope],
        }),
        includeWorkLogs:
          thread.agentPostKind === "thread" &&
          choice.scope === "with_replies" &&
          choice.includeWorkLogs,
      },
      signal,
    );
  } catch (error) {
    if (error instanceof Error && "code" in error) {
      if (error.code === "conflict") throw new PublicationChanged();
      if (
        error.code === "invalid_input" &&
        error.message.includes("private pull request needs to be published")
      )
        throw new PrivatePullRequired();
    }
    throw error;
  }
}
