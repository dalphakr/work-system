import assert from "node:assert/strict";
import test from "node:test";
import { CommandError } from "../src/api.ts";
import {
  channelFeedItems,
  isChannelReadPost,
  rejectsThreadFeedOption,
} from "../src/features/conversations/channel-feed.ts";

test("only published parent posts can place New or advance the parent read cursor (C-25, DM-19)", () => {
  const publishedAt = "2026-12-02T10:00:00.000Z";
  const post = { channelId: "parent", id: "root", publishedAt };
  const child = {
    ...post,
    id: "nested",
    channelId: "api",
    subChannel: { name: "API", type: "project", canPost: false },
  };
  const file = {
    ...post,
    id: "comment",
    channelId: "notes",
    subChannel: { name: "Docs/notes.md", type: "file", canPost: true },
  };
  const page = [
    child,
    post,
    file,
    { ...post, id: "join", activity: { type: "added" } },
    { ...post, id: "private", publishedAt: null },
  ];
  const counts = (row) => isChannelReadPost(row, "parent");
  assert.equal(page.find(counts).id, "root");
  assert.equal(page.findLast(counts).id, "root");
  assert.equal([child, file].some(counts), false);
});

test("only the old listInChannel enum rejection enables file-activity pagination", () => {
  const message = 'Invalid option: expected one of "events"|"hidden"';
  assert.ok(
    rejectsThreadFeedOption(new CommandError("invalid_input", message, 400)),
  );
  for (const failure of [
    new CommandError(
      "invalid_input",
      "Choose one of before, after, or around.",
      400,
    ),
    new CommandError("not_found", "Not found.", 404),
    new CommandError("forbidden", message, 403),
    new CommandError("internal_error", message, 500),
    new TypeError("Failed to fetch"),
  ])
    assert.equal(rejectsThreadFeedOption(failure), false);
});

test("an events-only page keeps separate milestones on one thread inside the common file activity window", () => {
  const at = (m) => new Date(Date.UTC(2026, 11, 1, 10, m)).toISOString();
  const entry = (id, m) => ({ id, threadId: "root", postedAt: at(m) });
  const first = entry("posted", 2),
    tenth = entry("ten", 5);
  const items = channelFeedItems(
    [],
    [
      { threadId: "f1", postedAt: at(1) },
      { threadId: "f2", postedAt: at(4) },
    ],
    true,
    false,
    false,
    false,
    [first, tenth, first],
  );
  assert.deepEqual(
    items.map((i) =>
      i.kind === "channel-event" ? i.event.id : i.activity.postedAt,
    ),
    ["posted", at(4), "ten"],
  );
});
