import { conversationCommands as c } from "@work-system/protocol/conversations";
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
    !post.deletedAt &&
    post.type === "thread" &&
    !post.dataReviewDiscussion
  );
}

export type Publication = {
  scope: "thread_only" | "with_replies";
  includeWorkLogs: boolean;
};

// A sheet is a snapshot. Recheck authorship, channel, ancestry, the
// selected scope and the message revision after the confirmation tap.
export async function publishPrivate(
  api: Pick<Workspace, "call">,
  me: Session,
  preview: Detail,
  channel: Channel,
  choice: Publication,
  signal: AbortSignal,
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
      throw Error("This thread is no longer available to publish.");
    if (
      detail.thread.parentThreadId &&
      !detail.ancestors.some(
        (row) => row.id === detail.thread.parentThreadId && !row.isPrivate,
      )
    )
      throw Error("Make the parent thread public first.");
  };
  check(preview);
  const latest = await api.call(c.getThread, { threadId }, signal);
  check(latest);
  if (
    latest.thread.body !== thread.body ||
    latest.thread.editedAt !== thread.editedAt ||
    latest.thread.agentPostKind !== thread.agentPostKind ||
    (choice.scope === "with_replies" &&
      (!preview.privateReplyCount ||
        latest.privateReplyCount !== preview.privateReplyCount))
  )
    throw Error(
      "This thread changed. Reopen it and check what will become public.",
    );
  return api.call(
    c.publishThread,
    {
      threadId,
      expectedMemberId: memberId,
      expectedWorkspaceId: me.workspace.id,
      scope: choice.scope,
      includeWorkLogs:
        thread.agentPostKind === "thread" &&
        choice.scope === "with_replies" &&
        choice.includeWorkLogs,
    },
    signal,
  );
}
