import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { threads } from "@work-system/db/schema/conversations";
import { eq } from "drizzle-orm";
import { ConversationCache } from "../../../../local/src/conversation-cache.ts";
import { remoteConversation } from "../../../../local/src/side-conversation.ts";
import { makeRegistry } from "../../commands.ts";
import { context } from "../../context.ts";

test("reply pages exchange only the two positions of an inverted, verified turn", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-reply-order-"));
  const connection = await openDatabase(directory);
  t.after(async () => {
    await connection.close();
    await rm(directory, { recursive: true, force: true });
  });
  const db = connection.db;
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Tied replies" })
    .returning();
  const memberId = randomUUID();
  await db
    .insert(user)
    .values({ id: memberId, name: "Owner", email: "owner@example.test" });
  const actor = { memberId, workspaceId: workspace.id, role: "owner" };
  await db
    .insert(members)
    .values({ id: memberId, workspaceId: workspace.id, role: "owner" });
  const registry = makeRegistry();
  const call = (name, input) =>
    db.transaction((tx) =>
      registry.commands.get(name).run(input, context(tx, actor)),
    );
  const { id: channelId } = await call("channel.create", { name: "General" });
  const threadId = randomUUID();
  await call("thread.syncPrivate", {
    id: threadId,
    channelId,
    body: "Original",
    kind: "thread",
    revision: 1,
  });
  // The actual 12.7 prompt and answer IDs straddle this ordinary reply.
  const promptId = "03f04a99-9782-4b15-828d-10b83c61bd69";
  const answerId = "01a221ac-53c4-7001-bd6b-45ef88f3bbf3";
  const middle = "02a221ac-53c4-4000-a123-111111111111";
  const at = "2026-11-28T10:21:11.492Z";
  await call("thread.create", {
    id: middle,
    parentThreadId: threadId,
    visibility: "private",
    body: "Concurrent reply",
  });
  await db.update(threads).set({ createdAt: at }).where(eq(threads.id, middle));
  const input = {
    threadId,
    runId: randomUUID(),
    requestId: randomUUID(),
    promptId,
    answerId,
    deviceKey: randomBytes(32).toString("hex"),
    deviceName: "Original device",
    harness: "codex",
    startedAt: at,
    prompt: "Follow-up",
    queueRevision: 1,
    settings: {
      harness: "codex",
      model: "fixture",
      effort: "low",
      permissionMode: "ask",
      planMode: false,
    },
  };
  const ack = await call("aiThread.sendPrompt", input);
  assert.deepEqual(await call("aiThread.sendPrompt", input), ack);
  const expected = [promptId, middle, answerId];
  for (const limit of [1, 2, 3]) {
    const found = [];
    let before;
    do {
      const page = await call("thread.listReplies", {
        threadId,
        limit,
        before,
      });
      found.unshift(...page.threads.map((row) => row.id));
      before = page.nextBefore;
      assert.ok(found.length <= expected.length);
    } while (before);
    assert.deepEqual(found, expected);
  }
  for (const [position, before] of expected.entries()) {
    const page = await call("thread.listReplies", {
      threadId,
      limit: 3,
      before,
    });
    assert.deepEqual(
      page.threads.map((row) => row.id),
      expected.slice(0, position),
    );
  }

  const page = (extra = {}) =>
    call("cache.exportChannel", { channelId, limit: 50, ...extra });
  const replay = { replayThreadId: threadId };
  const entry = (result, id) => result.posts.find((row) => row.post.id === id);
  const pending = await page(replay);
  assert.equal(entry(pending, answerId), undefined);
  assert.ok(!JSON.stringify(pending).includes(answerId));
  const complete = async ({ runId, deviceKey }) => {
    const claim = await call("agentRun.claimQueued", {
      runId,
      deviceKey,
      expectedRevision: 1,
      requestId: randomUUID(),
    });
    assert.equal(claim.outcome, "claimed");
    await call("agentRun.update", {
      runId,
      deviceKey,
      updateSeq: 1,
      state: "completed",
      body: "Confirmed reply",
    });
  };
  await complete(input);
  const raw = await page();
  assert.doesNotMatch(JSON.stringify(raw), /replayPromptKey/);
  const scoped = await page(replay);
  const key = entry(scoped, answerId).replayPromptKey;
  assert.ok(key);
  assert.equal(entry(scoped, promptId).replayPromptKey, key);
  assert.doesNotMatch(JSON.stringify(scoped), /replayPromptEdited/);
  assert.equal(entry(scoped, middle).replayPromptKey, undefined);
  assert.deepEqual(
    scoped.posts.map((e) => e.post),
    raw.posts.map((e) => e.post),
  );
  assert.doesNotMatch(
    JSON.stringify(await page({ replayThreadId: randomUUID() })),
    /replayPromptKey/,
  );

  const peer = randomUUID();
  await db
    .insert(user)
    .values({ id: peer, name: "Owner", email: "peer@example.test" });
  await db
    .insert(members)
    .values({ id: peer, workspaceId: workspace.id, role: "member" });
  await call("channel.addMembers", { channelId, memberIds: [peer] });
  const foreign = await db.transaction((tx) =>
    registry.commands
      .get("cache.exportChannel")
      .run(
        { channelId, limit: 50, ...replay },
        context(tx, { ...actor, memberId: peer, role: "member" }),
      ),
  );
  assert.doesNotMatch(JSON.stringify(foreign), /replayPromptKey/);
  assert.ok(!JSON.stringify(foreign).includes(promptId));
  assert.ok(!JSON.stringify(foreign).includes(answerId));

  // Force a page boundary between the two posts and collect their real
  // catch-up delta. An answer page must not disclose an off-page prompt ID.
  let pages = 0,
    changes = 0;
  const device = new ConversationCache(
    join(directory, "device"),
    memberId,
    async (name, request) => {
      if (name === "me.get")
        return { member: { id: memberId }, workspace: { id: workspace.id } };
      if (name === "cache.listChanges") changes++;
      if (name !== "cache.exportChannel") return call(name, request);
      pages++;
      const result = await page({ ...request, limit: 1 });
      if (entry(result, answerId))
        assert.ok(!JSON.stringify(result).includes(promptId));
      return result;
    },
    workspace.id,
  );
  const read = async () =>
    (await remoteConversation(device, threadId, channelId)).messages
      .map((m) => m.metadata.thread_id)
      .filter((id) => id !== threadId);
  assert.deepEqual(await read(), expected);
  assert.equal(pages, 4);
  assert.equal(changes, 1);
  const disk = await readFile(await device.threadFilePath(threadId), "utf8");
  assert.deepEqual(
    disk
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).id)
      .filter((id) => id !== threadId),
    [answerId, middle, promptId],
  );
  assert.doesNotMatch(disk, /replayPromptKey/);

  // A legacy upload is immutable. Only exact surviving frozen posts get
  // pairing evidence. A fresh read after an edit cannot pair an old version.
  const child = randomUUID();
  const refs = [answerId, middle, promptId].map((postId) => ({
    kind: "post",
    postId,
    text: entry(raw, postId).post.body,
  }));
  const side = {
    parentAiThreadId: threadId,
    baseRunId: input.runId,
    history: refs,
  };
  const upload = () =>
    call("thread.syncPrivate", {
      id: child,
      channelId,
      kind: "thread",
      body: "Legacy side question",
      revision: 1,
      parentThreadId: threadId,
      side,
    });
  await upload();
  const frozen = async () =>
    (await call("aiThread.getSideHistory", { aiThreadId: child })).side;
  assert.deepEqual((await frozen()).replyPairs, [{ promptId, answerId }]);
  assert.deepEqual(
    (await frozen()).history.map((p) => p.postId),
    [answerId, middle, promptId],
  );
  await upload();
  await call("thread.syncPrivate", {
    id: promptId,
    channelId,
    kind: "prompt",
    body: "Updated follow-up",
    revision: 2,
    parentThreadId: threadId,
  });
  assert.equal((await frozen()).replyPairs, undefined);
  const newer = await page(replay);
  assert.notEqual(entry(newer, promptId).replayPromptKey, key);
  // A legacy revision increment alone cannot prove a body edit.
  assert.doesNotMatch(JSON.stringify(newer), /replayPromptEdited/);
  assert.equal(
    entry(newer, answerId).replayPromptKey,
    entry(newer, promptId).replayPromptKey,
  );
  await call("thread.update", {
    threadId: promptId,
    body: "A revised schedule",
  });
  const edited = await page(replay);
  assert.equal(entry(edited, promptId).replayPromptEdited, true);
  assert.equal(entry(edited, answerId).replayPromptEdited, undefined);
  assert.equal(entry(edited, promptId).post.edited_at, null);
  const unscoped = await page();
  assert.deepEqual(
    edited.posts.map((e) => e.post),
    unscoped.posts.map((e) => e.post),
  );
  assert.doesNotMatch(JSON.stringify(unscoped), /replayPromptEdited/);
  assert.doesNotMatch(
    JSON.stringify(await page({ replayThreadId: child })),
    /replayPromptEdited/,
  );
  const other = await db.transaction((tx) =>
    registry.commands
      .get("cache.exportChannel")
      .run(
        { channelId, limit: 50, ...replay },
        context(tx, { ...actor, memberId: peer, role: "member" }),
      ),
  );
  assert.doesNotMatch(
    JSON.stringify(other),
    /replayPromptEdited|A revised schedule/,
  );
  const live = await remoteConversation(device, threadId, channelId);
  assert.deepEqual(
    [...live.editedPrompts],
    [[promptId, entry(edited, promptId).replayPromptKey]],
  );
  assert.doesNotMatch(
    await readFile(await device.threadFilePath(threadId), "utf8"),
    /replayPromptEdited|replayPromptKey|Edited prompt/,
  );
  const previous = await frozen();
  assert.equal(
    previous.history.find((p) => p.postId === promptId).text,
    "Follow-up",
  );
  assert.doesNotMatch(
    JSON.stringify(previous),
    /A revised schedule|replayPromptEdited/,
  );
  await db
    .update(threads)
    .set({ deletedAt: new Date().toISOString() })
    .where(eq(threads.id, promptId));
  const removed = await page(replay);
  assert.equal(entry(removed, promptId), undefined);
  assert.doesNotMatch(JSON.stringify(removed), /replayPromptEdited/);
  assert.equal(entry(removed, answerId).replayPromptKey, undefined);
  assert.equal((await frozen()).replyPairs, undefined);

  // Several parents still require one bounded lookup. Same-timestamp
  // private posts with the same roles, names and bodies are not proof.
  const turns = [];
  for (let index = 0; index < 8; index++) {
    const turn = {
      ...input,
      runId: randomUUID(),
      requestId: randomUUID(),
      promptId: randomUUID(),
      answerId: randomUUID(),
      parentThreadId: index % 2 ? middle : threadId,
    };
    await call("aiThread.sendPrompt", turn);
    await complete(turn);
    turns.push(turn);
  }
  const unbound = randomUUID();
  await call("thread.syncPrivate", {
    channelId,
    parentThreadId: threadId,
    id: unbound,
    kind: "answer",
    agentName: "Assistant",
    body: "Confirmed reply",
    createdAt: at,
    revision: 1,
  });
  let lookups = 0;
  const batch = await db.transaction(async (tx) => {
    const logger = tx.session.logger;
    tx.session.logger = {
      logQuery(query) {
        if (query.includes("confirmed_reply_pairs")) lookups++;
      },
    };
    try {
      return await registry.commands
        .get("cache.exportChannel")
        .run({ channelId, limit: 50, ...replay }, context(tx, actor));
    } finally {
      tx.session.logger = logger;
    }
  });
  assert.equal(lookups, 1);
  assert.equal(entry(batch, unbound).replayPromptKey, undefined);
  for (const turn of turns) {
    const marker = entry(batch, turn.promptId).replayPromptKey;
    assert.ok(marker);
    const answer = entry(batch, turn.answerId);
    // Deep posting already advances the answer clock by one millisecond.
    // Even a real queue binding cannot reorder those distinct instants.
    if (turn.parentThreadId === middle) {
      assert.notEqual(
        answer.post.posted_at,
        entry(batch, turn.promptId).post.posted_at,
      );
      assert.equal(answer.replayPromptKey, undefined);
    } else assert.equal(answer.replayPromptKey, marker);
  }
});
