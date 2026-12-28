import assert from "node:assert/strict";

// Only the fixture server sees synchronized rows. The runtime still parses
// the real authenticated export before deciding whether a session survived.
export function conversationSnapshot(store, cmd, input, member, channelId) {
  const root = store.list()[0];
  const runs = store.runs(root.id).filter((r) => r.state === "completed");
  const thread = {
    ...root,
    authorAgent: null,
    authorId: member,
    isPrivate: true,
    deletedAt: null,
    agentPostKind: "thread",
    replyCount: runs.length * 2,
  };
  if (cmd === "thread.get") {
    assert.equal(input.threadId, root.id);
    return { thread };
  }
  assert.equal(cmd, "cache.exportChannel");
  assert.equal(input.channelId, channelId);
  const rows = [
    thread,
    ...runs.flatMap((r) => [
      {
        id: r.promptId,
        body: r.prompt,
        createdAt: r.createdAt,
        parentThreadId: root.id,
        authorAgent: null,
      },
      {
        id: r.answerId,
        body: r.answer,
        createdAt: r.endedAt,
        parentThreadId: root.id,
        authorAgent: "Assistant",
      },
    ]),
  ];
  return {
    channel: {
      id: channelId,
      name: "Fixture",
      type: "workspace",
      project: null,
      parent_channel: null,
      status: "ready",
      updated_at: new Date().toISOString(),
    },
    context: null,
    cursor: runs.length,
    nextCursor: null,
    posts: rows.map((r) => ({
      rootId: root.id,
      authorId: member,
      post: {
        id: r.id,
        parent_id: r.parentThreadId,
        channel_id: channelId,
        author: "Writer",
        agent: r.authorAgent,
        ai_thread_id: root.id,
        posted_at: r.createdAt,
        edited_at: null,
        visibility: "private",
        type: "thread",
        issue: null,
        shared_from: null,
        deleted: false,
        body: r.body,
      },
    })),
  };
}
