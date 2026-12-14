import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { models, workspaces } from "@work-system/db/schema/account";
import { agentMentionReplies } from "@work-system/db/schema/agent-mention-replies";
import { agentActionCalls } from "@work-system/db/schema/agent-runs";
import {
  channelMembers,
  channels,
  threadMentions,
  threads,
} from "@work-system/db/schema/conversations";
import { and, eq } from "drizzle-orm";
import { listenToCommands } from "../../../test/command-http.fixture.mjs";
import { signup } from "../../../test/directory-session.fixture.mjs";
import { makeRegistry } from "../../commands.ts";
import { context } from "../../context.ts";

test("04 9-17: a resolved mention binds the public reply to its authenticated recipient and original discussion", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-mention-"));
  const host = await openDatabase(dir);
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { db } = host,
    workspaceId = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: "Mention fixture" });
  const a = await signup(host, "Author", workspaceId, secret),
    b = await signup(host, "Reader", workspaceId, secret);
  await db.insert(models).values({
    workspaceId,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const channelId = randomUUID();
  await db.insert(channels).values({
    id: channelId,
    name: "discussion",
    creatorId: a.id,
    type: "workspace",
    workspaceId,
  });
  await db
    .insert(channelMembers)
    .values([a, b].map((u) => ({ channelId, userId: u.id })));
  const registry = makeRegistry();
  const { invoke } = await listenToCommands(t, db, registry, secret);
  const create = registry.commands.get("thread.create"),
    reply = registry.commands.get("thread.replyToAgentMention");
  const agentId = randomUUID(),
    requestId = randomUUID();
  const actor = { workspaceId, memberId: a.id, role: "admin" };
  // Only the directory and external authentication boundary are fixtures.
  const mention = { requestId, memberId: a.id, agentId },
    verified = {
      workspaceId,
      memberId: a.id,
      agentId,
      name: "Verified fixture Agent",
    };
  const original = {
    id: randomUUID(),
    channelId,
    body: `[@Reader](member://${b.id}) @fixture please reply`,
  };
  const publish = (input) =>
    db.transaction((tx) =>
      create.run(input, {
        ...context(tx, actor),
        resolveAgentMentions: async (saved) => {
          assert.equal(saved.body, original.body);
          return [mention];
        },
      }),
    );
  const root = await publish(original);
  await publish(original);
  await assert.rejects(publish({ ...original, id: randomUUID() }), {
    code: "conflict",
  });
  assert.equal(
    (
      await db
        .select()
        .from(threadMentions)
        .where(eq(threadMentions.threadId, root.id))
    ).length,
    1,
  );
  assert.equal((await db.select().from(agentMentionReplies)).length, 1);
  await db.transaction((tx) =>
    registry.commands
      .get("thread.update")
      .run(
        { threadId: root.id, body: original.body + " (edited)" },
        { ...context(tx, actor), resolveAgentMentions: async () => [mention] },
      ),
  );
  assert.equal((await db.select().from(agentMentionReplies)).length, 1);
  const post = (
    body,
    identity = verified,
    as = { ...actor, agentId },
    id = requestId,
  ) =>
    db.transaction((tx) =>
      reply.run(
        { requestId: id, body },
        { ...context(tx, as), authenticatedMentionAgent: identity },
      ),
    );
  await assert.rejects(post("human", verified, actor), { code: "forbidden" });
  await assert.rejects(
    post("delegated", undefined, { ...actor, agentId, runId: randomUUID() }),
    { code: "forbidden" },
  );
  await assert.rejects(
    invoke(a, "thread.replyToAgentMention", { requestId, body: "same member" }),
    { status: 403 },
  );
  await assert.rejects(
    invoke(a, "thread.replyToAgentMention", {
      requestId,
      body: "forged",
      authenticatedMentionAgent: verified,
    }),
    { code: "invalid_input" },
  );
  // A reply target is chosen only by the authenticated recipient.
  await assert.rejects(
    invoke(a, "thread.replyToAgentMention", {
      requestId,
      body: "retargeted",
      parentThreadId: randomUUID(),
    }),
    { code: "forbidden" },
  );
  await assert.rejects(post("no proof", null, { ...actor, agentId }), {
    code: "forbidden",
  });
  const otherAgent = randomUUID();
  await assert.rejects(
    post(
      "wrong agent",
      { ...verified, agentId: otherAgent },
      { ...actor, agentId: otherAgent },
    ),
    { code: "not_found" },
  );
  await assert.rejects(
    post(
      "wrong member",
      { ...verified, memberId: b.id },
      { ...actor, memberId: b.id, agentId },
    ),
    { code: "not_found" },
  );
  await assert.rejects(
    post("unknown", verified, { ...actor, agentId }, randomUUID()),
    { code: "not_found" },
  );
  await assert.rejects(
    db.transaction(async (tx) => {
      await reply.run(
        { requestId, body: "aborted" },
        {
          ...context(tx, { ...actor, agentId }),
          authenticatedMentionAgent: verified,
        },
      );
      throw Error("roll back");
    }),
    /roll back/,
  );
  const [first, replay] = await Promise.all([
    post("first delivery"),
    post("redelivery"),
  ]);
  assert.equal(first.id, replay.id);
  assert.equal(first.body, replay.body);
  assert.equal((await db.select().from(agentActionCalls)).length, 0);
  const [record] = await db.select().from(agentMentionReplies);
  assert.deepEqual(
    {
      requestId: record.requestId,
      agentId: record.agentId,
      threadId: record.threadId,
      replyId: record.replyId,
    },
    { requestId, agentId, threadId: root.id, replyId: first.id },
  );
  const detail = await invoke(b, "thread.get", { threadId: first.id });
  assert.equal(detail.thread.parentThreadId, root.id);
  assert.equal(detail.thread.authorAgent, verified.name);
  assert.equal(detail.thread.authorId, a.id);
  assert.equal(detail.thread.body, first.body);
  const list = await invoke(b, "thread.listReplies", { threadId: root.id });
  assert.deepEqual(
    list.threads.map((row) => row.id),
    [first.id],
  );
  t.diagnostic(
    JSON.stringify({
      source: "isolated-authenticator-fixture",
      requestId,
      agentId,
      parentId: root.id,
      replyId: first.id,
      readerReplyId: detail.thread.id,
      authorAgent: detail.thread.authorAgent,
      replies: list.threads.length,
    }),
  );
  // A human cannot select the internal resolver or the author in the public wire.
  const plain = await invoke(b, "thread.create", {
    channelId,
    body: "@fixture",
    authorAgent: verified.name,
    resolvedAgentMentions: [{ ...mention, requestId: randomUUID() }],
  });
  assert.equal(plain.authorAgent, null);
  assert.equal((await db.select().from(agentMentionReplies)).length, 1);
  await db
    .delete(channelMembers)
    .where(
      and(
        eq(channelMembers.userId, a.id),
        eq(channelMembers.channelId, channelId),
      ),
    );
  await assert.rejects(post("after removal"), (e) =>
    ["forbidden", "not_found"].includes(e.code),
  );
  await db.insert(channelMembers).values({ channelId, userId: a.id });
  await db.delete(threads).where(eq(threads.id, first.id));
  await invoke(b, "thread.create", {
    id: first.id,
    parentThreadId: root.id,
    body: "replacement",
  });
  await assert.rejects(post("replaced"), { code: "not_found" });
});
