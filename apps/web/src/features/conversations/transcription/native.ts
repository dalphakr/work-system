import type { ConversationThread } from "@work-system/protocol/conversations";
import type { TranscriptTurn } from "@work-system/protocol/transcriptions";

type Post = Pick<ConversationThread, "id" | "deletedAt" | "transcription">;

export function recordingRoot(row?: Post) {
  return !!row && !row.deletedAt && row.transcription?.rootId === row.id;
}

export function topicPost(row?: Post) {
  return (
    !!row &&
    !row.deletedAt &&
    !recordingRoot(row) &&
    row.transcription?.topic !== undefined &&
    !row.transcription.turn
  );
}

// The server pages native replies newest first. Inspect only the visible direct
// children in display order. A partial page need not contain the boundary yet.
export function firstFollowUp(
  parent: ConversationThread | undefined,
  replies: readonly ConversationThread[],
  hidePrivate: boolean,
) {
  if (parent?.transcription?.status !== "ready" || parent.transcription.turn)
    return;
  const root = recordingRoot(parent);
  if (!root && !topicPost(parent)) return;
  let first: string | undefined;
  for (let index = replies.length - 1; index >= 0; index--) {
    const row = replies[index];
    if (
      !row ||
      row.deletedAt ||
      row.parentThreadId !== parent.id ||
      (hidePrivate && row.isPrivate) ||
      row.type === "activity" ||
      row.activity
    )
      continue;
    const meta = row.transcription;
    if (!meta) {
      // An ordinary reply can also be posted with a plugin or an Agent.
      first = row.id;
    } else if (
      meta.rootId === parent.transcription.rootId &&
      (root ? topicPost(row) : meta.turn?.topicThreadId === parent.id)
    )
      return first;
  }
}

// Revalidate the exact source and its topic before leaving the authorized
// original. A stale client may have cached a turn before topic IDs existed.
export function originalDestination(
  root: ConversationThread,
  turn: TranscriptTurn,
  {
    thread,
    ancestors,
  }: { thread: ConversationThread; ancestors: readonly ConversationThread[] },
) {
  const current = thread.transcription?.turn;
  const topicId =
    current?.topicThreadId ?? turn.topicThreadId ?? thread.parentThreadId;
  const parent = ancestors.find((row) => row.id === topicId);
  if (
    !recordingRoot(root) ||
    root.transcription?.status !== "ready" ||
    !current ||
    thread.deletedAt ||
    thread.id !== turn.threadId ||
    current.threadId !== thread.id ||
    current.id !== turn.id ||
    current.topic !== turn.topic ||
    thread.transcription?.rootId !== root.id ||
    thread.transcription.status !== "ready" ||
    !parent ||
    !topicPost(parent) ||
    parent.transcription?.rootId !== root.id ||
    parent.transcription.status !== "ready" ||
    parent.transcription.topic !== turn.topic ||
    parent.parentThreadId !== root.id ||
    thread.parentThreadId !== parent.id ||
    parent.channelId !== root.channelId ||
    thread.channelId !== root.channelId ||
    parent.isPrivate !== root.isPrivate ||
    thread.isPrivate !== root.isPrivate
  )
    return;
  return { kind: "thread", id: parent.id, replyId: thread.id };
}
