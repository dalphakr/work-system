import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { cloudAgents } from "@work-system/db/schema/cloud-agents";
import { threads } from "@work-system/db/schema/conversations";
import { bind, fixture } from "../agent-runs/context-access.fixture.mjs";

test("a local answer and the member's side prompt have different reply identities", async (t) => {
  const f = await fixture(t);
  const channelId = await f.channel("workshops");
  const parent = await f.post(channelId, "Workshop waitlist");
  const side = randomUUID();
  await f.call("thread.syncPrivate", {
    channelId,
    id: side,
    parentThreadId: parent.id,
    kind: "thread",
    agentName: "codex",
    body: "Draft an email for the waitlist.",
    revision: 1,
  });
  const read = async (threadId, who = f.owner) =>
    (await f.invoke(who, "thread.get", { threadId })).thread;
  const member = {
    authorId: f.owner.id,
    githubAuthor: null,
    authorAgent: null,
    authorCloudAgent: null,
  };
  const agent = { ...member, authorAgent: "codex", agentPostKind: "answer" };
  const run = await bind(f, channelId, parent.id, side);
  assert.deepEqual((await read(side)).replyAuthors, [agent]);
  await run.update(1, { state: "completed", body: "You are on the waitlist." });
  const completed = await read(side);
  assert.equal(completed.replyCount, 1);
  assert.deepEqual(completed.replyAuthors, [agent]);
  assert.deepEqual(completed.replyAuthorIds, [f.owner.id]);
  assert.deepEqual((await read(parent.id)).replyAuthors, [member]);
  const peer = await read(parent.id, f.member);
  assert.equal(peer.replyCount, 0);
  assert.deepEqual(peer.replyAuthors, []);
  assert.deepEqual(peer.replyAuthorIds, []);

  await f.call("thread.syncPrivate", {
    channelId,
    id: randomUUID(),
    parentThreadId: side,
    kind: "prompt",
    agentName: "codex",
    body: "Mention the deadline.",
    revision: 1,
  });
  assert.deepEqual((await read(side)).replyAuthors, [member, agent]);
});

test("reply counts include repeats but only the three newest distinct authors appear", async (t) => {
  const f = await fixture(t);
  const channelId = await f.channel("planning");
  const { id: threadId } = await f.post(channelId, "Schedule");
  const read = async (who = f.owner) =>
    (await f.invoke(who, "thread.get", { threadId })).thread;
  const reply = (second, fields) => {
    const at = new Date(second * 1000).toISOString();
    return f.db.insert(threads).values({
      id: randomUUID(),
      parentThreadId: threadId,
      rootId: threadId,
      path: [threadId],
      channelId,
      authorId: f.owner.id,
      isPrivate: false,
      body: "Update",
      createdAt: at,
      publishedAt: at,
      ...fields,
    });
  };
  const local = { agentPostKind: "answer", authorAgent: "Editor" };
  await reply(1, { authorId: f.member.id });
  await reply(2, local);
  // A tool can post under the member's identity with the same attribution.
  await reply(3, { authorAgent: "Editor" });
  await reply(4, local);
  const mixed = await read();
  assert.equal(mixed.replyCount, 4);
  assert.deepEqual(mixed.replyAuthorIds, [f.owner.id, f.member.id]);
  assert.deepEqual(
    mixed.replyAuthors.map((a) => [a.authorId, a.agentPostKind, a.authorAgent]),
    [
      [f.owner.id, "answer", "Editor"],
      [f.owner.id, undefined, null],
      [f.member.id, undefined, null],
    ],
  );

  const [cloud] = await f.db
    .insert(cloudAgents)
    .values({
      workspaceId: await f.as(f.owner, (ctx) => ctx.actor.workspaceId),
      memberId: f.owner.id,
      service: "chatgpt_dot",
      alias: "Editor",
      status: "disconnected",
    })
    .returning();
  await reply(5, { authorCloudAgentId: cloud.id, authorAgent: "Old alias" });
  await reply(6, { authorCloudAgentId: cloud.id, authorAgent: "Editor" });
  assert.deepEqual(
    (await read()).replyAuthors.map((a) => a.authorCloudAgent?.id),
    [cloud.id, undefined, undefined],
  );
  await reply(7, { ...local, authorAgent: "Reviewer" });
  await reply(7, local);
  await reply(8, { ...local, deletedAt: new Date().toISOString() });
  const latest = await read();
  assert.equal(latest.replyCount, 8);
  assert.deepEqual(latest.replyAuthorIds, mixed.replyAuthorIds);
  assert.deepEqual(
    latest.replyAuthors.map((a) => [
      a.agentPostKind,
      a.authorAgent,
      a.authorCloudAgent?.id,
    ]),
    [
      ["answer", "Editor", undefined],
      ["answer", "Reviewer", undefined],
      [undefined, "Editor", cloud.id],
    ],
  );
  assert.equal(latest.replyAuthors[2].authorCloudAgent.disconnected, true);

  // A private reply must not displace a public author for another reader.
  await reply(9, {
    agentPostKind: "answer",
    isPrivate: true,
    publishedAt: null,
  });
  const owner = await read();
  assert.equal(owner.replyCount, 9);
  assert.equal(owner.replyAuthors[0].agentPostKind, "answer");
  assert.equal(owner.replyAuthors[0].authorAgent, "Agent");
  const peer = await read(f.member);
  assert.equal(peer.replyCount, latest.replyCount);
  assert.deepEqual(peer.replyAuthors, latest.replyAuthors);
  assert.deepEqual(peer.replyAuthorIds, latest.replyAuthorIds);
});
