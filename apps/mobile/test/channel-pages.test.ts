import assert from "node:assert/strict";
import test from "node:test";
import {
  type FileActivity,
  isChannelReadPost,
} from "@work-system/protocol/channel-feed";
import type { ChannelEventItem } from "@work-system/protocol/conversations";
import type { Thread, Workspace } from "../src/api.ts";
import { channelItems, channelPages } from "../src/channel-pages.ts";

function at(second: number) {
  return new Date(Date.UTC(2026, 5, 10, 13, 35, second)).toISOString();
}
function post(time: number, overrides: Partial<Thread> = {}) {
  return {
    id: `p${time}`,
    createdAt: at(time),
    publishedAt: at(time),
    channelId: "main",
    isPrivate: false,
    ...overrides,
  } as Thread;
}
function activity(time: number): FileActivity {
  return {
    kind: "thread_posted",
    threadId: `f${time}`,
    fileChannelId: "fc",
    authorId: "m",
    authorName: "Mina",
    projectId: "p",
    path: "README.md",
    firstLine: "Plans",
    postedAt: at(time),
  };
}
function event(time: number): ChannelEventItem {
  return {
    id: `e${time}`,
    kind: "thread_active",
    threadId: "topic",
    sourceChannelId: "child",
    sourceChannelName: "Updates",
    authorId: null,
    authorName: null,
    authorAgent: null,
    replyCount: 3,
    firstLine: "Plans",
    postedAt: at(time),
  };
}
const options = () =>
  channelPages(
    {
      call() {
        throw new Error("No request expected");
      },
    } as Pick<Workspace, "call">,
    { type: "project", projectId: "p", id: "main" },
    at(8),
  );
test("date jumps preserve both cursor types if the next items have disappeared", () => {
  const { posts, files } = options();
  assert.deepEqual(posts.initialPageParam, { around: { at: at(8) } });
  assert.deepEqual(files.initialPageParam, { around: at(8) });
  const empty = { threads: [], nextBefore: null };
  const afterEvent = posts.getPreviousPageParam({
    ...empty,
    nextAfter: "e9",
    events: [event(9)],
  });
  assert.ok(afterEvent);
  assert.deepEqual(posts.getNextPageParam(empty, [], afterEvent), {
    around: { eventId: "e9" },
  });
  assert.deepEqual(
    posts.getNextPageParam(
      { ...empty, nextBefore: "e8", events: [event(9)] },
      [],
      afterEvent,
    ),
    { before: "e8" },
  );
  const afterPost = posts.getPreviousPageParam({ ...empty, nextAfter: "p7" });
  assert.ok(afterPost);
  assert.deepEqual(posts.getNextPageParam(empty, [], afterPost), {
    around: { threadId: "p7" },
  });
  const cursor = { postedAt: at(7), threadId: "f7" };
  const afterFile = files.getPreviousPageParam({
    items: [activity(7)],
    nextBefore: null,
    nextAfter: cursor,
  });
  assert.ok(afterFile);
  assert.deepEqual(
    files.getNextPageParam({ items: [], nextBefore: null }, [], afterFile),
    { around: at(7) },
  );
});
test("intersect loaded ranges, retaining separate activity on the same thread", () => {
  const more = { hasNextPage: true, hasPreviousPage: true };
  const pages = [
    {
      threads: [post(6), post(7, { isPrivate: true }), post(11)],
      events: [event(7)],
      nextBefore: "p6",
    },
    {
      threads: [post(1), post(3), post(6)],
      events: [event(4), event(7)],
      nextBefore: "p1",
    },
  ];
  const both = channelItems(
    { ...more, data: { pages } },
    {
      ...more,
      data: {
        pages: [
          { items: [activity(10), activity(6), activity(2)], nextBefore: null },
          { items: [activity(2)], nextBefore: null },
        ],
      },
    },
  );
  const ids = both.map((row) =>
    row.kind === "activity"
      ? row.activity.threadId
      : row.kind === "post"
        ? row.post.id
        : row.event.id,
  );
  assert.deepEqual(ids, ["f2", "p3", "e4", "f6", "p6", "e7", "p7", "f10"]);
  assert.equal(
    isChannelReadPost(post(6, { channelId: "child" }), "main"),
    false,
  );
  assert.equal(isChannelReadPost(post(6), "main"), true);
  const local = channelItems({ ...more, data: { pages } });
  assert.equal(
    local.some((row) => row.kind === "activity"),
    false,
  );
  assert.equal(local.length, 7);
  for (const flags of [{ isEnabled: false }, { isError: true }]) {
    assert.deepEqual(
      channelItems(
        { ...more, data: { pages } },
        {
          hasNextPage: true,
          hasPreviousPage: true,
          ...flags,
          data: { pages: [{ items: [activity(7)], nextBefore: null }] },
        },
      ),
      local,
    );
  }
});
