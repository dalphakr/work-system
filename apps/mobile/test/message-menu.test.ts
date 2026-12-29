import assert from "node:assert/strict";
import test from "node:test";
import {
  canEdit,
  canMarkUnread,
  deleteDescription,
  deleteScrollOffset,
  messageExcerpt,
} from "../src/message-menu.ts";

const origin = "https://workspace.example.test";
const channel = { id: "room", joined: true, type: "project" } as const;
const published = {
  channelId: channel.id,
  type: "thread",
  isPrivate: false,
  publishedAt: "2026-12-27T10:00:00.000Z",
  parentThreadId: null,
  sendToChannel: false,
  deletedAt: null,
} as const;

test("manual unread uses the post's timeline, regardless of who sent it", () => {
  const own = { ...published, authorId: "me" };
  const reply = { ...own, parentThreadId: "parent" };
  assert.ok(canMarkUnread(own, channel));
  assert.ok(!canMarkUnread(reply, channel));
  assert.ok(canMarkUnread({ ...reply, sendToChannel: true }, channel));
  assert.ok(!canMarkUnread(own, { ...channel, id: "other" }));
  assert.ok(!canMarkUnread(own, undefined));
  assert.ok(!canMarkUnread({ ...own, type: "activity" }, channel));
  assert.ok(!canMarkUnread({ ...own, isPrivate: true }, channel));
  assert.ok(!canMarkUnread({ ...own, deletedAt: own.publishedAt }, channel));
  assert.ok(!canMarkUnread({ ...own, publishedAt: null }, channel));
  assert.ok(
    !canMarkUnread(
      { ...own, subChannel: { type: "file", name: "Plans", canPost: true } },
      channel,
    ),
  );
});

test("a reader can set a direct discussion cursor without joining a project", () => {
  const reader = { ...channel, joined: false };
  assert.ok(!canMarkUnread(published, reader));
  for (const type of ["file", "table", "rdb", "metric_view", "schema"] as const)
    assert.ok(canMarkUnread(published, { ...reader, type }));
  assert.ok(canMarkUnread(published, { ...channel, type: "dm" }));
});

test("the warning quotes the visible first line and preserves the reply warning", () => {
  const body =
    "[@Mina](member://person) check **the plan**\n\n[Cost](attachment://id)";
  assert.equal(
    deleteDescription({ body, replyCount: 3 }, origin),
    "“@Mina check the plan”\nThis can't be undone. Replies will stay, and this thread will show as deleted.",
  );
  assert.equal(
    deleteDescription(
      { body: "[Plan.pdf](attachment://doc)", replyCount: 0 },
      origin,
    ),
    "“Plan.pdf”\nThis can't be undone.",
  );
  assert.equal(messageExcerpt("", origin), "");
  assert.equal(
    messageExcerpt("[a_b.pdf](attachment://file)", origin),
    "a_b.pdf",
  );
  assert.equal(
    messageExcerpt("![photo.png](attachment://img)", origin),
    "Image",
  );
  assert.equal(
    deleteDescription({ body: "🟣".repeat(81), replyCount: 0 }, origin),
    `“${"🟣".repeat(79)}…”\nThis can't be undone.`,
  );
});

test("a delete target stays outside the actual dialog when the list has room", () => {
  const port = { top: 50, bottom: 750 };
  const dialog = { top: 310, bottom: 490 };
  const row = { top: 360, bottom: 422, height: 62 };
  assert.equal(deleteScrollOffset(row, dialog, port, 500), 124);
  assert.equal(deleteScrollOffset(row, dialog, port, 20), -142);
  assert.equal(
    deleteScrollOffset({ ...row, top: 510, bottom: 572 }, dialog, port, 20),
    0,
  );
  const long = { top: 300, bottom: 1020, height: 720 };
  assert.equal(deleteScrollOffset(long, dialog, port, 400), 162);
});

test("edit and deletion cannot be inherited from a connector or GitHub author", () => {
  const own = { ...published, authorId: "me", authorAgent: null };
  assert.ok(canEdit(own, "me"));
  assert.ok(!canEdit(own, "other"));
  assert.ok(!canEdit({ ...own, type: "pr" }, "me"));
  assert.ok(!canEdit({ ...own, deletedAt: own.publishedAt }, "me"));
  assert.ok(canEdit({ ...own, isPrivate: true }, "me"));
  assert.ok(
    canEdit({ ...own, isPrivate: true, authorAgent: "A local agent" }, "me"),
  );
  assert.ok(
    !canEdit(
      { ...own, isPrivate: true, authorAgent: "A local agent" },
      "another",
    ),
  );
  assert.ok(
    !canEdit(
      {
        ...own,
        authorCloudAgent: {
          id: "dot",
          service: "chatgpt_dot",
          disconnected: false,
        },
      },
      "me",
    ),
  );
  assert.ok(
    !canEdit(
      {
        ...own,
        githubAuthor: { id: "writer", login: "writer", avatarUrl: null },
      },
      "me",
    ),
  );
});
