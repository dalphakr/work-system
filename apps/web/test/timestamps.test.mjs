import assert from "node:assert/strict";
import test from "node:test";
import {
  activityTimestamp,
  postTimestamp,
  threadTimestamp,
} from "../src/features/timestamps.ts";

test("post and activity timestamps show the same exact instant in English", (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2024-01-10T01:05:59Z"),
  });
  const event = "2024-01-09T01:05:59Z";
  const post = postTimestamp(event, true);
  assert.match(post.timestamp, /January (8|9), 2024 \(edited\)/);
  const activity = activityTimestamp(event);
  assert.equal(activity.timestamp, "1 day ago");
  assert.equal(post.timestampTitle, activity.timestampTitle);
  assert.match(post.timestampTitle, /January (8|9), 2024 at .*(AM|PM)/);
  assert.doesNotMatch(post.timestampTitle, /오전|오후|:59:/);
});

test("a published PR and its shared card display the publication instant and only later public edits", () => {
  const draft = {
    createdAt: "2026-11-25T01:08:00Z",
    editedAt: "2026-11-26T01:20:00Z",
    isPrivate: true,
    publishedAt: null,
  };
  const published = {
    ...draft,
    isPrivate: false,
    publishedAt: "2026-11-28T01:40:00Z",
  };
  assert.deepEqual(threadTimestamp(draft), postTimestamp(draft.createdAt));
  assert.deepEqual(
    threadTimestamp(published),
    postTimestamp(published.publishedAt),
  );
  assert.deepEqual(
    threadTimestamp({ ...published, editedAt: null }),
    postTimestamp(published.publishedAt),
  );
  assert.deepEqual(
    threadTimestamp({ ...published, editedAt: "2026-11-28T01:41:00Z" }),
    postTimestamp(published.publishedAt, true),
  );
});

test("split and floating rows shorten the date without losing edits or the exact tooltip", () => {
  const post = {
    createdAt: "2026-09-16T01:03:00Z",
    publishedAt: null,
    editedAt: "2026-09-17T01:03:00Z",
    isPrivate: false,
  };
  const wide = threadTimestamp(post, "standard");
  for (const size of ["compact", "floating"]) {
    const row = threadTimestamp(post, size);
    assert.ok(row.timestamp.length < wide.timestamp.length);
    assert.match(row.timestamp, /^Sep .* \(edited\)$/);
    assert.equal(row.timestampTitle, wide.timestampTitle);
  }
});
