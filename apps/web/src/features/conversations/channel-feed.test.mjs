import assert from "node:assert/strict";
import test from "node:test";
import { channelFeedItems } from "./channel-feed.ts";

const at = (minute) =>
  new Date(Date.UTC(2026, 10, 28, 10, minute)).toISOString();
const post = (id, minute) => ({
  id,
  createdAt: at(0),
  publishedAt: at(minute),
});
const event = (threadId, minute) => ({ threadId, postedAt: at(minute) });
const ids = (feed) =>
  feed.map((row) =>
    row.kind === "post" ? row.post.id : row.activity.threadId,
  );

test("file activity and posts retain their published order across two independent cursors", () => {
  const posts = [post("p3", 3), post("p5", 5), post("p6", 5)];
  const activity = [event("e4", 4), event("e2", 2)];
  assert.deepEqual(ids(channelFeedItems(posts, activity, true, true)), [
    "p3",
    "e4",
    "p5",
    "p6",
  ]);
  assert.deepEqual(
    ids(
      channelFeedItems(
        [post("p1", 1), ...posts],
        [...activity, event("e2", 2)],
        false,
        false,
      ),
    ),
    ["p1", "e2", "p3", "e4", "p5", "p6"],
  );
  assert.deepEqual(
    ids(channelFeedItems(posts, [event("e7", 7)], false, true)),
    ["e7"],
  );
});

test("a date jump window stops at the newer edge both streams have loaded (01 C-14)", () => {
  const posts = [post("p3", 3), post("p5", 5), post("p8", 8)];
  const activity = [event("e4", 4), event("e6", 6), event("e9", 9)];
  // Posts beyond p8 aren't loaded yet, so e9 waits for them.
  assert.deepEqual(
    ids(channelFeedItems(posts, activity, false, false, true, false)),
    ["p3", "e4", "p5", "e6", "p8"],
  );
  // Activity beyond e6 isn't loaded yet, so p8 waits for it.
  assert.deepEqual(
    ids(
      channelFeedItems(posts, activity.slice(0, 2), false, false, false, true),
    ),
    ["p3", "e4", "p5", "e6"],
  );
});
