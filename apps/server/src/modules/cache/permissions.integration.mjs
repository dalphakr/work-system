import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { models, workspaces } from "@work-system/db/schema/account";
import { channelContexts } from "@work-system/db/schema/context";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { and, eq } from "drizzle-orm";
import { ConversationCache } from "../../../../local/src/conversation-cache.ts";
import { remoteConversation } from "../../../../local/src/side-conversation.ts";
import { listenToCommands } from "../../../test/command-http.fixture.mjs";
import { signup } from "../../../test/directory-session.fixture.mjs";
import { makeRegistry } from "../../commands.ts";
import { context } from "../../context.ts";

async function files(dir) {
  const values = [];
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const file = join(dir, item.name);
    values.push(
      item.isDirectory() ? await files(file) : await readFile(file, "utf8"),
    );
  }
  return values.join("\n");
}

test("current answer dependencies govern exports, idle polls, MCP context and imported histories", {
  timeout: 120000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cache rights "));
  const host = await openDatabase(join(dir, "db"));
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { db } = host,
    workspaceId = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: "Isolated cache" });
  const owner = await signup(host, "CacheOwner", workspaceId, secret);
  const peer = await signup(host, "CachePeer", workspaceId, secret);
  const registry = makeRegistry();
  const { invoke, origin } = await listenToCommands(t, db, registry, secret);
  await db.insert(models).values({
    workspaceId,
    creatorId: owner.id,
    modelId: "fixture",
    alias: "Local",
    baseUrl: origin,
    secret: "",
    keyLast4: "",
  });
  const call = (name, input) => invoke(owner, name, input);
  async function channel(name, type = "workspace") {
    const id = randomUUID();
    await db
      .insert(channels)
      .values({ id, workspaceId, name, type, creatorId: owner.id });
    await db
      .insert(channelMembers)
      .values([owner, peer].map((who) => ({ channelId: id, userId: who.id })));
    return id;
  }
  const first = await channel("private-origin", "group_dm"),
    middle = await channel("bridge"),
    last = await channel("destination");
  const self = await call("dm.open", { memberId: owner.id });
  for (const channelId of [self.id, first]) {
    await db.insert(channelContexts).values({
      channelId,
      summary: "UNVERIFIED-AUTOMATIC-LEGACY",
      state: "ready",
    });
    assert.equal(
      (await call("cache.exportChannel", { channelId })).context,
      null,
    );
  }
  const src = await call("thread.create", {
    channelId: first,
    body: "Choose the ferry.",
  });
  const bridge = await call("thread.share", {
    channelId: middle,
    threadId: src.id,
    body: "Review.",
  });
  const card = await call("thread.share", {
    channelId: last,
    threadId: bridge.id,
    body: "Member note.",
  });
  const anchor = { channelId: last, threadId: card.id };
  const {
    cursor: { accessId: contextAccessId },
  } = await call("context.assemble", anchor);
  assert.ok(contextAccessId);
  const id = randomUUID(),
    answerId = randomUUID();
  await call("thread.syncPrivate", {
    channelId: last,
    id,
    kind: "thread",
    revision: 1,
    parentThreadId: card.id,
    body: "Original question.",
  });
  const binding = {
    runId: randomUUID(),
    deviceKey: randomBytes(32).toString("hex"),
  };
  await call("agentRun.bind", {
    ...binding,
    threadId: id,
    answerId,
    harness: "codex",
    startedAt: new Date().toISOString(),
    deviceName: "Synthetic",
  });
  const update = (updateSeq, fields) =>
    call("agentRun.update", {
      ...binding,
      updateSeq,
      contextAccessId,
      ...fields,
    });
  const page = (limit = 200, cursor) =>
    call("cache.exportChannel", { channelId: last, limit, cursor });
  await update(1, { body: "Not yet complete" });
  assert.doesNotMatch(JSON.stringify(await page()), /Not yet complete/);
  const marker = "FERRY-RESTRICTED-621";
  await update(2, { body: marker, state: "completed" });
  const after = await call("thread.create", {
    channelId: last,
    body: "Unrelated later post.",
  });
  const prior = await page();
  assert.match(JSON.stringify(prior), /FERRY-RESTRICTED-621/);
  assert.ok(!JSON.stringify(prior).includes(contextAccessId));
  const changes = () =>
    call("cache.listChanges", { channelIds: [last], cursor: prior.cursor });
  const device = (name) =>
    new ConversationCache(join(dir, name), owner.id, call, workspaceId);
  const local = device("first"),
    other = device("second");
  const read = async (cache) =>
    (await remoteConversation(cache, id, last)).messages.map(
      (m) => m.content[0].text,
    );
  await local.refresh();
  assert.doesNotMatch(await files(local.dir), /UNVERIFIED-AUTOMATIC-LEGACY/);
  assert.deepEqual(await read(local), ["Original question.", marker]);
  const delegated = await call("auth.delegate", { agentId: "cache-fixture" });
  async function mcp(method, params) {
    const response = await fetch(`${origin}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${delegated.token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    assert.equal(response.status, 200);
    const { result } = await response.json();
    return result;
  }
  const tools = (await mcp("tools/list", {})).tools.map((tool) => tool.name);
  for (const name of [
    "context_get_thread",
    "get_thread",
    "thread_listReplies",
    "search_threads",
  ])
    assert.ok(tools.includes(name), name);
  const current = async () => {
    const result = await mcp("tools/call", {
      name: "context_get_thread",
      arguments: { threadId: id, parts: ["following"] },
    });
    assert.ok(!result.isError);
    return JSON.stringify(result);
  };
  assert.match(await current(), /FERRY-RESTRICTED-621/);
  const excerpt = (threadId, fields) =>
    mcp("tools/call", {
      name: "context_get_thread",
      arguments: { threadId, excerpt: fields },
    });
  const original = await excerpt(card.id, {
    sourceThreadId: src.id,
    query: "ferry",
  });
  assert.match(JSON.stringify(original), /Choose the ferry/);
  const answerPage = await excerpt(answerId, { offset: 0 });
  assert.match(JSON.stringify(answerPage), /FERRY-RESTRICTED-621/);
  await db
    .delete(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, first),
        eq(channelMembers.userId, owner.id),
      ),
    );
  const delta = await changes();
  assert.equal(delta.cursor, prior.cursor);
  assert.ok(delta.deletedPosts.some((d) => d.id === answerId));
  assert.ok(!delta.upsertPosts.some((p) => p.post.id === answerId));
  assert.ok(!(await current()).includes(marker));
  for (const result of [
    await excerpt(card.id, { sourceThreadId: src.id, query: "ferry" }),
    await excerpt(answerId, { offset: 0 }),
  ]) {
    assert.equal(result.isError, true);
    assert.doesNotMatch(
      JSON.stringify(result),
      /Choose the ferry|FERRY-RESTRICTED-621/,
    );
  }
  const deniedRaw = await mcp("tools/call", {
    name: "get_thread",
    arguments: { threadId: answerId },
  });
  assert.equal(deniedRaw.isError, true);
  assert.ok(!JSON.stringify(deniedRaw).includes(marker));
  await local.refresh();
  assert.ok(!(await files(local.dir)).includes(marker));
  assert.deepEqual(await read(other), ["Original question."]);
  assert.ok(!(await files(other.dir)).includes(marker));
  assert.ok(
    !JSON.stringify(
      await invoke(peer, "cache.exportChannel", { channelId: last }),
    ).includes(id),
  );
  const returned = [];
  let cursor;
  do {
    const part = await page(1, cursor);
    returned.push(...part.posts.map((e) => e.post.id));
    cursor = part.nextCursor;
  } while (cursor);
  assert.deepEqual(
    returned,
    prior.posts.map((e) => e.post.id).filter((pid) => pid !== answerId),
  );
  assert.ok(returned.includes(after.id));
  await db
    .insert(channelMembers)
    .values({ channelId: first, userId: owner.id });
  assert.ok((await changes()).upsertPosts.some((p) => p.post.id === answerId));
  await local.refresh();
  assert.deepEqual(
    (await local.history(id)).map((m) => m.content[0].text),
    ["Original question.", marker],
  );
  await call("thread.update", { threadId: src.id, body: "Take the train." });
  await local.refresh();
  assert.ok(!(await files(local.dir)).includes(marker));
  assert.deepEqual(await read(other), ["Original question."]);
  assert.equal(
    (await call("thread.get", { threadId: answerId })).thread.body,
    marker,
  );
  await call("thread.delete", { threadId: bridge.id });
  await local.refresh();
  const disk = await files(local.dir);
  assert.ok(!disk.includes(marker));
  assert.equal(
    (await page()).posts.find((p) => p.post.id === card.id).post.shared_from,
    null,
  );
  assert.match(disk, /Member note\./);

  // Query count stays independent of the number of answers on a page.
  const bulk = await channel("throughput");
  const actor = { memberId: owner.id, role: "admin", workspaceId };
  async function measure(name, input) {
    let count = 0;
    const start = performance.now();
    const result = await db.transaction(async (tx) => {
      const previous = tx.session.logger;
      tx.session.logger = {
        logQuery() {
          count++;
        },
      };
      try {
        return await registry.commands.get(name).run(input, context(tx, actor));
      } finally {
        tx.session.logger = previous;
      }
    });
    const ms = performance.now() - start;
    assert.ok(count > 0 && count < 40, `unexpected query count: ${count}`);
    t.diagnostic(
      `${name} ${input.limit ?? "idle"}: ${count} SQL queries, ${ms.toFixed(1)} ms`,
    );
    return { count, result };
  }
  for (let i = 0; i < 5; i++) {
    await db.insert(threads).values(
      Array.from({ length: 240 }, (_, j) => {
        const row = randomUUID();
        return {
          id: row,
          channelId: bulk,
          isPrivate: false,
          rootId: row,
          path: [],
          authorId: owner.id,
          body: `Answer ${i * 240 + j}`,
          agentPostKind: "answer",
          authorAgent: "Test",
        };
      }),
    );
  }
  const small = await measure("cache.exportChannel", {
    channelId: bulk,
    limit: 1,
  });
  const large = await measure("cache.exportChannel", {
    channelId: bulk,
    limit: 500,
  });
  assert.equal(large.result.posts.length, 500);
  assert.equal(large.count, small.count);
  const idle = await measure("cache.listChanges", {
    channelIds: [bulk],
    cursor: large.result.cursor,
  });
  assert.equal(idle.result.upsertPosts.length, 0);
});
