import type {
  ConversationChannel,
  ConversationThread,
} from "@work-system/protocol/conversations";
import type { Session } from "../../feature";

export type ChannelDisplay = Pick<
  ConversationChannel,
  "name" | "type" | "folderPath"
>;

interface AgentDetail {
  ownerId?: string;
  sync?: { state: string };
  pendingReplyIds?: string[];
  thread: {
    id: string;
    channelId: string;
    parentThreadId?: string | null;
    projectId?: string | null;
    channelDisplay?: ChannelDisplay;
    harness: string;
    body: string;
    createdAt?: string;
    visibility?: "private" | "public";
  };
  runs: {
    id?: string;
    threadId?: string;
    parentThreadId?: string;
    postCreatedAt?: string;
    promptId?: string;
    answerId?: string;
    agentName?: string;
    prompt: string;
    answer: string;
    createdAt?: string;
  }[];
  history: {
    metadata: {
      thread_id: string;
      parent_id?: string | null;
      author?: string;
      agent?: string | null;
      visibility?: string;
      posted_at?: string;
      kind?: string;
    };
    content: { text: string }[];
  }[];
}

interface ReplyPair {
  runId: string;
  channelId: string;
  ownerId: string;
  parentId: string;
  promptId: string;
  answerId: string;
  createdAt: string;
}

function privateMemberRow(
  row: ConversationThread | undefined,
  pair: ReplyPair,
  kind: "prompt" | "answer",
) {
  return (
    row?.isPrivate &&
    !row.publishedAt &&
    !row.deletedAt &&
    row.authorId === pair.ownerId &&
    row.channelId === pair.channelId &&
    row.parentThreadId === pair.parentId &&
    row.agentPostKind === kind
  );
}

export function mergeAgentReplies(
  serverRows: readonly ConversationThread[],
  localRows: readonly ConversationThread[],
  replyPairs: readonly ReplyPair[] = [],
) {
  const rows = new Map(serverRows.map((row) => [row.id, row]));
  const serverCount = rows.size;
  for (const row of localRows) if (!rows.has(row.id)) rows.set(row.id, row);
  const pairKeys = new Map<string, string>();
  const tiedPrompts = new Map<string, ConversationThread>();
  for (const pair of replyPairs) {
    const prompt = rows.get(pair.promptId);
    const answer = rows.get(pair.answerId);
    if (
      !prompt ||
      !answer ||
      !privateMemberRow(prompt, pair, "prompt") ||
      !privateMemberRow(answer, pair, "answer")
    )
      continue;
    const at = Date.parse(pair.createdAt);
    const promptAt = Date.parse(prompt.createdAt);
    if (
      !Number.isFinite(at) ||
      !Number.isFinite(promptAt) ||
      Date.parse(answer.createdAt) !== at ||
      promptAt < at
    )
      continue;
    if (promptAt === at) {
      // A reserved prompt ID does not encode its position within the turn.
      tiedPrompts.set(answer.id, prompt);
      continue;
    }
    // A .510 immediate bind copied Run.createdAt to the answer, but the server
    // timestamped the prompt on receipt. Only this exact local pair can fix its display.
    rows.set(prompt.id, { ...prompt, createdAt: pair.createdAt });
    pairKeys.set(prompt.id, prompt.id);
    pairKeys.set(answer.id, prompt.id);
  }
  const ordered = [...rows.values()];
  // Keep the server's original ordering for replies published together.
  if (pairKeys.size || rows.size !== serverCount)
    ordered.sort((a, b) => {
      const elapsed =
        Date.parse(a.publishedAt ?? a.createdAt) -
        Date.parse(b.publishedAt ?? b.createdAt);
      if (elapsed) return elapsed;
      if (a.isPrivate !== b.isPrivate) return a.isPrivate ? 1 : -1;
      if (!a.isPrivate) return 0;
      const ak = pairKeys.get(a.id) ?? a.id;
      const bk = pairKeys.get(b.id) ?? b.id;
      return ak.localeCompare(bk) || Number(a.id !== ak) - Number(b.id !== bk);
    });
  if (!tiedPrompts.size) return ordered;
  const visible = new Map<string, ConversationThread>();
  for (const row of ordered) {
    const prompt = tiedPrompts.get(row.id);
    // Map keeps the first position, including when the prompt was already displayed.
    if (prompt) visible.set(prompt.id, prompt);
    visible.set(row.id, row);
  }
  return [...visible.values()];
}

export function projectAgentThread(
  session: Session,
  detail: AgentDetail | undefined,
  parentId?: string,
  serverParent?: ConversationThread,
) {
  if (
    !detail ||
    detail.ownerId !== session.member.id ||
    detail.sync?.state === "rejected"
  )
    return null;
  const { thread, runs } = detail;
  if (!thread.id || !thread.channelId || !thread.createdAt) return null;
  const root: ConversationThread = {
    id: thread.id,
    channelId: thread.channelId,
    parentThreadId: thread.parentThreadId ?? null,
    rootId: thread.id,
    authorId: session.member.id,
    authorAgent: null,
    body: thread.body,
    createdAt: thread.createdAt,
    agentPostKind: "thread",
    type: "thread",
    // Another device's publication reaches the local store (04 13-8).
    isPrivate: thread.visibility !== "public",
    isFollowing: false,
    canCreateIssue: false,
    savedState: null,
    sendToChannel: false,
    publishedAt: null,
    editedAt: null,
    deletedAt: null,
    source: null,
    shared: false,
    sourceDeleted: false,
    replyCount: 0,
    shareCount: 0,
    reactions: [],
  };
  const replies = new Map<string, ConversationThread>();
  for (const { metadata, content } of detail.history) {
    if (
      !metadata.parent_id ||
      metadata.thread_id === thread.id ||
      !metadata.author ||
      !metadata.posted_at ||
      !(
        metadata.visibility === "public" ||
        (metadata.visibility === "private" &&
          metadata.author === detail.ownerId)
      )
    )
      continue;
    const kind = metadata.kind;
    replies.set(metadata.thread_id, {
      ...root,
      id: metadata.thread_id,
      parentThreadId: metadata.parent_id,
      createdAt: metadata.posted_at,
      authorId: metadata.author,
      authorAgent: metadata.agent ?? null,
      isPrivate: metadata.visibility === "private",
      agentPostKind:
        kind === "thread" || kind === "prompt" || kind === "answer"
          ? kind
          : null,
      body: content.map((c) => c.text).join("\n"),
    });
  }
  for (const run of runs) {
    if (!run.createdAt) continue;
    if (
      run.promptId &&
      run.promptId !== thread.id &&
      !replies.has(run.promptId)
    )
      replies.set(run.promptId, {
        ...root,
        id: run.promptId,
        parentThreadId: run.parentThreadId ?? thread.id,
        createdAt: run.postCreatedAt ?? run.createdAt,
        agentPostKind: "prompt",
        body: run.prompt,
      });
    if (run.answerId && !replies.has(run.answerId))
      replies.set(run.answerId, {
        ...root,
        id: run.answerId,
        parentThreadId: run.parentThreadId ?? thread.id,
        createdAt: run.postCreatedAt ?? run.createdAt,
        // Runs from before the answer kept its Agent's name show the harness.
        authorAgent: run.agentName ?? thread.harness,
        agentPostKind: "answer",
        body: run.answer,
      });
  }
  const selected =
    parentId && parentId !== thread.id
      ? (replies.get(parentId) ??
        (serverParent?.id === parentId ? { ...serverParent } : undefined))
      : root;
  if (!selected) return null;
  const direct = [...replies.values()].filter(
    (row) => row.parentThreadId === selected.id,
  );
  const counts = new Map<string, number>();
  for (const row of replies.values())
    if (row.parentThreadId)
      counts.set(row.parentThreadId, (counts.get(row.parentThreadId) ?? 0) + 1);
  for (const row of [selected, ...direct])
    row.replyCount = counts.get(row.id) ?? 0;
  const channel: ConversationChannel = {
    id: thread.channelId,
    name: thread.channelDisplay?.name ?? "Private thread",
    type:
      thread.channelDisplay?.type ??
      (thread.projectId ? "project" : "workspace"),
    folderPath: thread.channelDisplay?.folderPath ?? "",
    projectId: thread.projectId ?? null,
    description: "",
    memberCount: 0,
    participants: [],
    unreadNotifications: 0,
    notificationLevel: "mentions",
    unreadCount: 0,
    isDefault: false,
    joined: true,
    archived: false,
    canPost: true,
    unread: false,
    lastReadAt: null,
  };
  const replyPairs: ReplyPair[] = [];
  for (const run of runs) {
    const parent = run.parentThreadId ?? thread.id;
    if (
      !selected.isPrivate ||
      selected.deletedAt ||
      parent !== selected.id ||
      (run.threadId && run.threadId !== thread.id) ||
      !run.id ||
      !run.promptId ||
      !run.answerId ||
      !run.createdAt ||
      new Set([run.id, run.promptId, run.answerId, thread.id]).size !== 4
    )
      continue;
    replyPairs.push({
      runId: run.id,
      ownerId: session.member.id,
      channelId: thread.channelId,
      parentId: parent,
      promptId: run.promptId,
      answerId: run.answerId,
      createdAt: run.postCreatedAt ?? run.createdAt,
    });
  }
  const ordered = mergeAgentReplies([], direct, replyPairs);
  const pending = new Set(detail.pendingReplyIds);
  return {
    root: selected,
    channel,
    replyPairs,
    replies: ordered,
    pendingReplies: ordered.filter((row) => pending.has(row.id)),
  };
}
