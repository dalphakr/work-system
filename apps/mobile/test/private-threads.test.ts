import assert from "node:assert/strict";
import test from "node:test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import type {
  Channel,
  CommandOutput,
  Session,
  Thread,
  Workspace,
} from "../src/api.ts";
import { messageRouting } from "../src/composer-text.ts";
import { draft } from "../src/drafts.ts";
import { conversationSafeText } from "../src/links.ts";
import { editableTarget } from "../src/message-edit-state.ts";
import {
  mayPublish,
  privateReplies,
  publishPrivate,
  readableBranch,
  restrictDraft,
} from "../src/private-threads.ts";

const post = {
  id: "post",
  channelId: "channel",
  authorId: "author",
  body: "My private draft",
  isPrivate: true,
  type: "thread",
  parentThreadId: null,
  deletedAt: null,
  authorAgent: null,
  agentPostKind: null,
  editedAt: null,
} as Thread;
const me = {
  member: { id: "author" },
  workspace: { id: "workspace" },
} as Session;
const channel = { id: "channel", canPost: true, archived: false } as Channel;
type Detail = CommandOutput<typeof c.getThread>;
const preview: Detail = { thread: post, ancestors: [], privateReplyCount: 2 };
test("private ancestry is scoped to the author even if a reply claims to be public", () => {
  const branch = { ...preview, ancestors: [post] };
  assert.ok(readableBranch(branch, "author"));
  assert.ok(!readableBranch(branch, "owner"));
  assert.ok(
    !readableBranch(
      { ...branch, thread: { ...post, isPrivate: false } },
      "author",
    ),
  );
  assert.ok(
    !readableBranch(
      { ...branch, ancestors: [{ ...post, channelId: "somewhere" }] },
      "author",
    ),
  );
  assert.ok(editableTarget(post, post, "author"));
  assert.ok(!editableTarget(post, { ...post, isPrivate: false }, "author"));
});
test("a private draft never carries an old or restored mirror into a send", () => {
  const legacy = draft.parse({ mirror: true, body: "예산" });
  assert.equal(messageRouting(legacy, true).sendToChannel, true);
  const locked = restrictDraft(legacy, true);
  assert.equal(locked.isPrivate, true);
  assert.equal(locked.mirror, false);
  assert.equal(restrictDraft(locked, false).isPrivate, true);
  assert.equal(
    messageRouting({ ...locked, mirror: true }, true).sendToChannel,
    false,
  );
  assert.equal(
    messageRouting({ ...locked, isPrivate: false }, true).sendToChannel,
    false,
  );
});
test("transferred Markdown keeps private link labels out of the body, search and previews", () => {
  const origin = "https://team.example.test";
  const text = conversationSafeText(
    "[A private label](thread://a)\n\n[Another name][hidden]\n\n[hidden]: /#/thread/b\n\n[Web](https://other.example.test/)",
    origin,
  );
  assert.ok(!text.includes("A private label"));
  assert.ok(!text.includes("Another name"));
  assert.match(text, /Private conversation/);
  assert.ok(text.includes("[Web](https://other.example.test/)"));
});
test("publication verifies the latest revision and scope before one explicit author-bound request", async () => {
  const writes: unknown[] = [];
  let response = preview;
  const api = {
    call: async (
      command: typeof c.getThread | typeof c.publishThread,
      data: unknown,
    ) => {
      if (command.name === c.getThread.name) return response;
      writes.push(data);
      return { ...post, isPrivate: false };
    },
  } as Pick<Workspace, "call">;
  const publish = (base = preview) =>
    publishPrivate(
      api,
      me,
      base,
      channel,
      { scope: "with_replies", includeWorkLogs: true },
      new AbortController().signal,
    );
  assert.ok(!mayPublish({ ...post, type: "pr" }, "author"));
  assert.ok(!mayPublish({ ...post, dataReviewDiscussion: true }, "author"));
  await assert.rejects(
    publish({
      ...preview,
      thread: { ...post, parentThreadId: "root" },
      ancestors: [{ ...post, id: "root" }],
    }),
    /parent/,
  );
  for (response of [
    { ...preview, privateReplyCount: 3 },
    { ...preview, thread: { ...post, body: "New body" } },
    { ...preview, thread: { ...post, authorId: "another" } },
    { ...preview, thread: { ...post, type: "pr" as const } },
    { ...preview, thread: { ...post, isPrivate: false } },
  ])
    await assert.rejects(publish());
  assert.equal(writes.length, 0);
  response = preview;
  await publish();
  assert.deepEqual(writes, [
    {
      threadId: post.id,
      scope: "with_replies",
      includeWorkLogs: false,
      expectedMemberId: "author",
      expectedWorkspaceId: "workspace",
    },
  ]);
});

test("disclosure counts include off-page direct replies but never other authors or grandchildren", () => {
  const hidden = { ...post, id: "hidden", parentThreadId: post.id };
  const other = { ...hidden, id: "foreign", authorId: "other" };
  const child = { ...hidden, id: "child", parentThreadId: hidden.id };
  const page = [hidden, other, child, { ...hidden, channelId: "different" }];
  const parent = {
    ...preview,
    thread: { ...post, isPrivate: false },
    visiblePrivateDirectReplies: 4,
  };
  assert.deepEqual(privateReplies(parent, page, post.authorId ?? ""), {
    direct: [hidden],
    loaded: 1,
    count: 4,
  });
  assert.equal(
    privateReplies(
      { ...parent, visiblePrivateDirectReplies: undefined },
      page,
      "other-member",
    ).count,
    0,
  );
  assert.deepEqual(privateReplies(preview, page, "author"), {
    direct: [hidden],
    loaded: 0,
    count: 0,
  });
});
