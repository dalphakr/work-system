import assert from "node:assert/strict";
import test from "node:test";
import type { Channel } from "../src/api.ts";
import {
  channelUnread,
  lastPublicReply,
  locationLabel,
  matchesRecipients,
  newReplies,
  recentFirst,
  supportsSubChannels,
} from "../src/foundation-state.ts";

test("A new public post moves its DM ahead of empty rooms and ties keep server order", () => {
  function conversation(id: string, postedAt?: string) {
    const latestPost = postedAt
      ? {
          id,
          postedAt,
          authorId: "a",
          authorName: "Anna",
          authorAgent: null,
          mine: false,
          preview: "Ready",
        }
      : null;
    return { id, latestPost };
  }
  const rooms = [
    conversation("self"),
    conversation("empty"),
    conversation("earlier", "2026-12-10T19:02:00+09:00"),
    conversation("active", "2026-12-10T10:05:00Z"),
    conversation("invalid", "bad time"),
  ];
  assert.deepEqual(
    rooms.sort(recentFirst).map((room) => room.id),
    ["active", "earlier", "self", "empty", "invalid"],
  );
});

test("A group must contain exactly the selected active people and the viewer", () => {
  function group(
    ...ids: string[]
  ): Pick<Channel, "joined" | "participants" | "type"> {
    return {
      type: "group_dm",
      joined: true,
      participants: ids.map((id) => ({
        id,
        name: "Same name",
        active: true,
        avatar: null,
      })),
    };
  }
  const ids = ["a", "b"];
  const exact = group("b", "self", "a");
  assert.ok(matchesRecipients(exact, "self", ids));
  for (const other of [
    group("self", "a", "c"),
    group("self", "a", "b", "c"),
    group("self", "b", "b"),
    group("a", "b"),
    { ...exact, joined: false },
  ]) {
    assert.equal(matchesRecipients(other, "self", ids), false);
  }
  assert.equal(matchesRecipients(exact, "self", ["self", "a"]), false);
  for (const person of exact.participants)
    if (person.id === "b") person.active = false;
  assert.equal(matchesRecipients(exact, "self", ids), false);
});

test("The display setting follows membership and project feed support, independent of manager status and children", () => {
  assert.ok(
    supportsSubChannels({ joined: true, type: "project", projectId: "p" }),
  );
  assert.equal(
    supportsSubChannels({ joined: false, type: "project", projectId: "p" }),
    false,
  );
  for (const type of [
    "workspace",
    "self",
    "dm",
    "group_dm",
    "file",
    "rdb",
    "schema",
    "table",
    "metric_view",
  ] as const)
    assert.equal(
      supportsSubChannels({ joined: true, type, projectId: "p" }),
      false,
    );
});

test("A cleared channel can still have an unread notice, independent of reply counts", () => {
  const room = {
    joined: true,
    unread: false,
    unreadCount: 0,
    unreadNotifications: 0,
  };
  assert.equal(channelUnread(room), false);
  assert.ok(channelUnread({ ...room, unreadNotifications: 1 }));
  assert.equal(channelUnread({ ...room, joined: false, unread: true }), false);
  const post = { unread: true, replyCount: 4 };
  assert.equal(newReplies(post), 0);
  assert.equal(newReplies({ ...post, unreadReplyCount: 2 }), 2);
  assert.equal(newReplies({ ...post, unreadReplyCount: 5 }), 0);
  assert.equal(newReplies({ ...post, unread: false, unreadReplyCount: 1 }), 0);
});

test("A later private, deleted or nested reply cannot advance the read cursor", () => {
  const direct = {
    id: "post",
    parentThreadId: "root",
    isPrivate: false,
    deletedAt: null,
  };
  const page = [
    direct,
    { ...direct, id: "nested", parentThreadId: "post" },
    { ...direct, id: "hidden", isPrivate: true },
    { ...direct, id: "gone", deletedAt: "2026-12-11" },
  ];
  assert.equal(lastPublicReply("root", page)?.id, "post");
  assert.equal(lastPublicReply("root", page.slice(1)), undefined);
  assert.equal(
    locationLabel("Dashboard > # discussion"),
    "Dashboard › # discussion",
  );
});
