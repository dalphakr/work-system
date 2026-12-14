import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ConversationCache } from "../src/conversation-cache.ts";

test("old JSONL and a refresh spanning server versions order posts by instant", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cache-timestamps-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = {
    id: "root",
    channelId: "room",
    parentThreadId: null,
    authorId: "author",
    authorAgent: null,
    body: "root",
    createdAt: "2026-12-02T03:01:02.000Z",
    deletedAt: null,
    isPrivate: false,
    replyCount: 1,
  };
  const reply = {
    ...root,
    id: "reply",
    parentThreadId: root.id,
    replyCount: 0,
    createdAt: "2026-12-02 03:01:02.123+00",
  };
  const cache = new ConversationCache(dir, "author", async (name) => {
    if (name === "thread.get") return { thread: root };
    assert.equal(name, "thread.listReplies");
    return { threads: [reply], nextBefore: null };
  });
  await cache.cacheThread(root.id);
  const rows = await cache.history(root.id);
  const ids = (records) => records.map((r) => r.metadata.thread_id);
  assert.deepEqual(ids(rows), ["root", "reply"]);
  rows[0].metadata.posted_at = "2026-12-02 12:01:02+09";
  await writeFile(
    cache.file(root.id),
    rows
      .reverse()
      .map((r) => JSON.stringify(r))
      .join("\n"),
  );
  assert.deepEqual(ids(await cache.history(root.id)), ["root", "reply"]);
});

test("legacy refresh drops locations when a shared thread is no longer readable", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cache-legacy-share-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const post = {
    id: "share",
    channelId: "ds-destination",
    parentThreadId: null,
    authorId: "author",
    authorAgent: null,
    body: "Shared discussion",
    createdAt: "2026-12-02T03:01:02.000Z",
    deletedAt: null,
    isPrivate: false,
    replyCount: 0,
    shared: true,
    source: { id: "original", channelId: "dt-origin" },
  };
  let allowed = true;
  const cache = new ConversationCache(dir, "author", async (name, input) => {
    if (name === "me.get") return { member: { id: "author" } };
    if (name === "thread.listAgentRoots") return { threads: [] };
    if (name === "thread.listInChannel")
      return { threads: allowed ? [post] : [], nextBefore: null };
    if (name === "thread.get") return { thread: post };
    assert.equal(name, "context.getChannel");
    const { channelId } = input;
    return {
      channelId,
      location: {
        channelId,
        rdbId: "db",
        rdbName: "Records",
        schema: "public",
        ...(channelId === post.channelId
          ? { type: "schema" }
          : { type: "table", table: "orders" }),
      },
    };
  });
  await cache.refresh([post.channelId]);
  const [{ metadata }] = await cache.history(post.id);
  assert.equal(metadata.channel_location.schema, "public");
  assert.equal(metadata.shared_from_location.table, "orders");
  allowed = false;
  await cache.refresh([post.channelId]);
  assert.deepEqual(await cache.history(post.id), []);
  const channel = await cache.readChannelMeta(post.channelId);
  assert.ok(!channel?.shared_locations && !channel?.location);
});
