import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { models, workspaces } from "@work-system/db/schema/account";
import { agentMentionReplies } from "@work-system/db/schema/agent-mention-replies";
import { cloudAgents } from "@work-system/db/schema/cloud-agents";
import {
  channelAgents,
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { listenToCommands } from "../../../test/command-http.fixture.mjs";
import { signup } from "../../../test/directory-session.fixture.mjs";
import { makeRegistry } from "../../commands.ts";
import { context } from "../../context.ts";
import { notify } from "./activity.ts";
import {
  cancelAgentMentions,
  settleAgentMentions,
} from "./cloud-agent-access.ts";

test("04 9-17 / 01 I-08·I-09·T-07: a cloud Agent is called once per post, joins the public channel and answers under its own name", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-cloud-agent-"));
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
    .values({ id: workspaceId, name: "Cloud fixture" });
  const a = await signup(host, "Author", workspaceId, secret),
    b = await signup(host, "Reader", workspaceId, secret),
    c = await signup(host, "Third", workspaceId, secret);
  await db.insert(models).values({
    workspaceId,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const [dot] = await db
    .insert(cloudAgents)
    .values({
      workspaceId,
      memberId: a.id,
      service: "chatgpt_dot",
      alias: "Dot",
      status: "connected",
      credentialHash: randomUUID(),
    })
    .returning();
  const [waiting] = await db
    .insert(cloudAgents)
    .values({
      workspaceId,
      memberId: b.id,
      service: "chatgpt_dot",
      alias: "Waiting",
    })
    .returning();
  const [echo] = await db
    .insert(cloudAgents)
    .values({
      workspaceId,
      memberId: b.id,
      service: "chatgpt_dot",
      alias: "Echo",
      status: "connected",
      credentialHash: randomUUID(),
    })
    .returning();
  // A disconnected Agent leaves the mention menu (P-249).
  await db.insert(cloudAgents).values({
    workspaceId,
    memberId: a.id,
    service: "chatgpt_dot",
    alias: "Gone",
    status: "disconnected",
  });
  const channel = async (type, name, people, extra = {}) => {
    const id = randomUUID();
    await db.insert(channels).values({
      id,
      name,
      creatorId: people[0].id,
      type,
      workspaceId,
      ...extra,
    });
    await db
      .insert(channelMembers)
      .values(people.map((u) => ({ channelId: id, userId: u.id })));
    return id;
  };
  // Dot's connector A is not in "lobby", so the mention there is the auto-join case.
  const lobby = await channel("workspace", "lobby", [b]);
  const general = await channel("workspace", "general", [a, b]);
  const dm = await channel("dm", "dm", [a, b]);
  const own = await channel("self", "me", [a]);
  const thirdOwn = await channel("self", "me", [c]);
  const projectId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Secret",
    identifier: "SEC",
    repository: "fixture/secret",
    repositoryId: "secret-fixture",
    defaultBranch: "main",
    visibility: "private",
  });
  await db
    .insert(projectMembers)
    .values([a, b].map((u) => ({ projectId, userId: u.id, role: "member" })));
  await db.insert(repositoryGrants).values(
    [a, b].map((u) => ({
      projectId,
      memberId: u.id,
      login: u.id,
      state: "granted",
    })),
  );
  const hidden = await channel("project", "secret", [a, b], { projectId });
  const registry = makeRegistry();
  const { invoke } = await listenToCommands(t, db, registry, secret);
  const mention = `[@Dot](agent://${dot.id})`;
  const requests = () => db.select().from(agentMentionReplies);

  // Any member may call it (P-249); one request per post and Agent.
  const root = await invoke(b, "thread.create", {
    channelId: lobby,
    body: `${mention} summarize this`,
  });
  assert.equal((await requests()).length, 1);
  assert.deepEqual(
    (await invoke(b, "channel.listAgents", { channelId: lobby })).map(
      (agent) => agent.alias,
    ),
    ["Dot"],
  );
  assert.equal((await db.select().from(channelAgents)).length, 1);
  // An edit adds only new mentions; a pending Agent is never called.
  await invoke(b, "thread.update", {
    threadId: root.id,
    body: `${mention} summarize this, and [@Waiting](agent://${waiting.id})`,
  });
  const [request] = await requests();
  assert.equal((await requests()).length, 1);
  assert.equal(request.agentId, dot.id);
  assert.equal(request.memberId, a.id);

  const identity = {
    workspaceId,
    memberId: a.id,
    agentId: dot.id,
    name: "Dot",
  };
  const answer = (body, requestId = request.requestId) =>
    db.transaction((tx) =>
      registry.commands.get("thread.replyToAgentMention").run(
        { requestId, body },
        {
          ...context(tx, {
            workspaceId,
            memberId: a.id,
            // A user-permission Agent acts as a member whatever its
            // connecting member's role (P-249), as the CLI dispatcher sets it.
            role: "member",
            agentId: dot.id,
          }),
          authenticatedMentionAgent: identity,
        },
      ),
    );
  // Mentions in its answer, its own or another cloud Agent's, create no
  // request, so Agents can't keep calling each other (P-249). Redelivery
  // keeps one post.
  const reply = await answer(`Done. ${mention} [@Echo](agent://${echo.id})`);
  const again = await answer("redelivered");
  assert.equal(again.id, reply.id);
  assert.equal((await requests()).length, 1);
  const read = await invoke(b, "thread.get", { threadId: reply.id });
  assert.equal(read.thread.authorAgent, "Dot");
  assert.equal(read.thread.authorId, a.id);
  assert.deepEqual(read.thread.authorCloudAgent, {
    id: dot.id,
    service: "chatgpt_dot",
    disconnected: false,
  });
  const replies = await invoke(b, "thread.listReplies", { threadId: root.id });
  assert.deepEqual(
    replies.threads.map((row) => [row.id, row.authorCloudAgent?.id]),
    [[reply.id, dot.id]],
  );
  // A person's post never carries the Agent mark.
  assert.equal(
    (await invoke(b, "thread.get", { threadId: root.id })).thread
      .authorCloudAgent,
    null,
  );
  // The answer notifies like any reply, named by the Agent (05, 01 T-07).
  const noticeOf = async (who, threadId) =>
    (await invoke(who, "notification.list", {})).find(
      (note) => note.thread.id === threadId,
    );
  const toB = await noticeOf(b, reply.id);
  assert.equal(toB.type, "reply");
  assert.equal(toB.actor.agent, "Dot");
  assert.equal(toB.actor.cloudAgent?.id, dot.id);
  // The member who connected it is notified too: they didn't write it, and
  // the Agent's post doesn't make them follow the thread.
  const asked = await invoke(a, "thread.create", {
    channelId: general,
    body: `${mention} what changed?`,
  });
  const [askedRequest] = await db
    .select()
    .from(agentMentionReplies)
    .where(eq(agentMentionReplies.threadId, asked.id));
  const told = await answer("Two things.", askedRequest.requestId);
  const toA = await noticeOf(a, told.id);
  assert.equal(toA.type, "reply");
  assert.equal(toA.actor.cloudAgent?.id, dot.id);
  assert.equal(
    (await invoke(a, "thread.get", { threadId: root.id })).thread.isFollowing,
    false,
  );

  // Where it may be called (01 I-08).
  const listed = async (who, channelId, threadId, withBlocked) =>
    (
      await invoke(who, "channel.mentionableAgents", {
        channelId,
        threadId,
        withBlocked,
      })
    ).map((agent) =>
      [agent.alias, agent.status, agent.blocked].filter(Boolean).join(":"),
    );
  assert.deepEqual(await listed(a, general), [
    "Dot:connected",
    "Echo:connected",
    "Waiting:pending",
  ]);
  assert.deepEqual(await listed(a, dm), []);
  assert.deepEqual(await listed(a, hidden), []);
  assert.deepEqual(await listed(a, own), ["Dot:connected"]);
  // Where none can be called, the menu learns why when it asks (P-249).
  assert.deepEqual(await listed(a, dm, undefined, true), [
    "Dot:connected:dm",
    "Echo:connected:dm",
  ]);
  assert.deepEqual(await listed(a, hidden, undefined, true), [
    "Dot:connected:private-project",
    "Echo:connected:private-project",
  ]);
  assert.deepEqual(await listed(a, own, undefined, true), ["Dot:connected"]);
  assert.deepEqual(await listed(c, thirdOwn), []);
  assert.deepEqual(await listed(c, thirdOwn, undefined, true), [
    "Dot:connected:self-others",
    "Echo:connected:self-others",
  ]);
  const secretPost = await invoke(a, "thread.create", {
    channelId: general,
    body: "secret",
  });
  await db
    .update(threads)
    .set({ isPrivate: true })
    .where(eq(threads.id, secretPost.id));
  assert.deepEqual(await listed(a, general, secretPost.id), []);
  assert.deepEqual(await listed(a, general, secretPost.id, true), [
    "Dot:connected:private-post",
    "Echo:connected:private-post",
  ]);
  // A mention in a DM or private project makes no request.
  await invoke(a, "thread.create", { channelId: dm, body: mention });
  await invoke(a, "thread.create", { channelId: hidden, body: mention });
  assert.equal((await requests()).length, 2);
  // The connector's own chat: request without joining a channel.
  const ownPost = await invoke(a, "thread.create", {
    channelId: own,
    body: mention,
  });
  assert.equal((await requests()).length, 3);
  assert.equal((await db.select().from(channelAgents)).length, 2);

  // A renamed Agent shows its current alias on earlier posts, like a member's
  // name, in the post, its notification and the chat's latest post (P-249).
  const [ownRequest] = await db
    .select()
    .from(agentMentionReplies)
    .where(eq(agentMentionReplies.threadId, ownPost.id));
  await answer("Noted.", ownRequest.requestId);
  await db
    .update(cloudAgents)
    .set({ alias: "Dottie" })
    .where(eq(cloudAgents.id, dot.id));
  assert.equal(
    (await invoke(b, "thread.get", { threadId: reply.id })).thread.authorAgent,
    "Dottie",
  );
  assert.equal((await noticeOf(b, reply.id)).actor.agent, "Dottie");
  const latest = (await invoke(a, "dm.list", {})).find(
    (room) => room.id === own,
  ).latestPost;
  assert.equal(latest.authorAgent, "Dottie");
  assert.equal(latest.authorCloudAgent?.id, dot.id);
  assert.equal(latest.mine, false);
  await db
    .update(cloudAgents)
    .set({ alias: "Dot" })
    .where(eq(cloudAgents.id, dot.id));

  // Deleting the post cancels its request.
  const removed = await invoke(a, "thread.create", {
    channelId: general,
    body: `${mention} later`,
  });
  await invoke(a, "thread.delete", { threadId: removed.id });
  const [deleted] = await db
    .select()
    .from(agentMentionReplies)
    .where(eq(agentMentionReplies.threadId, removed.id));
  assert.ok(deleted.cancelledAt);
  await assert.rejects(answer("too late", deleted.requestId), {
    code: "not_found",
  });

  // A post the Agent can no longer read is cancelled when the queue is read.
  const lost = await invoke(a, "thread.create", {
    channelId: general,
    body: `${mention} check`,
  });
  await db
    .update(threads)
    .set({ isPrivate: true })
    .where(eq(threads.id, lost.id));
  const actor = { workspaceId, memberId: a.id, role: "admin" };
  const open = await db.transaction((tx) =>
    settleAgentMentions(context(tx, actor), dot),
  );
  // The own-chat request was answered above, so nothing else is waiting.
  assert.equal(open.length, 0);
  const [cancelled] = await db
    .select()
    .from(agentMentionReplies)
    .where(eq(agentMentionReplies.threadId, lost.id));
  assert.ok(cancelled.cancelledAt);

  // Disconnecting cancels everything still waiting.
  await invoke(a, "thread.create", {
    channelId: general,
    body: `${mention} once more`,
  });
  assert.equal(
    (await requests()).filter((row) => !row.completed && !row.cancelledAt)
      .length,
    1,
  );
  await db.transaction((tx) =>
    cancelAgentMentions(context(tx, actor), { agentId: dot.id }),
  );
  assert.equal(
    (await requests()).filter((row) => !row.completed && !row.cancelledAt)
      .length,
    0,
  );

  // A disconnected Agent leaves the channel's participants (P-249).
  await invoke(a, "cloudAgent.disconnect", { id: dot.id });
  assert.ok(
    !(await invoke(b, "channel.listAgents", { channelId: lobby })).some(
      (agent) => agent.id === dot.id,
    ),
  );
});

// P-269: what a member allows on a cloud Agent's request card is the Agent's
// action. Its notices name the Agent; the member who allowed it isn't told.
test("04 9-17 / P-269: a notice for an allowed request names the cloud Agent", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-cloud-agent-allowed-"));
  const host = await openDatabase(dir);
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { db } = host,
    workspaceId = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "Allowed" });
  const a = await signup(host, "Connector", workspaceId, secret),
    b = await signup(host, "Allower", workspaceId, secret),
    c = await signup(host, "Reader", workspaceId, secret);
  await db.insert(models).values({
    workspaceId,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const [dot] = await db
    .insert(cloudAgents)
    .values({
      workspaceId,
      memberId: a.id,
      service: "chatgpt_dot",
      alias: "Dot",
      status: "connected",
      credentialHash: randomUUID(),
    })
    .returning();
  const channelId = randomUUID();
  await db.insert(channels).values({
    id: channelId,
    name: "general",
    creatorId: a.id,
    type: "workspace",
    workspaceId,
  });
  await db
    .insert(channelMembers)
    .values([a, b, c].map((u) => ({ channelId, userId: u.id })));
  const registry = makeRegistry();
  const { invoke } = await listenToCommands(t, db, registry, secret);
  const post = await invoke(c, "thread.create", {
    channelId,
    body: "Release notes",
  });
  const [thread] = await db
    .select()
    .from(threads)
    .where(eq(threads.id, post.id));
  await db.transaction(async (tx) => {
    const allowed = {
      ...context(tx, { workspaceId, memberId: b.id, role: "member" }),
      onBehalfOfCloudAgent: { id: dot.id, alias: "Dot" },
    };
    for (const person of [a, b, c])
      await notify(allowed, thread, person.id, "reply");
  });
  const noticeOf = async (who) =>
    (await invoke(who, "notification.list", {})).find(
      (note) => note.thread.id === post.id,
    );
  for (const person of [a, c]) {
    const notice = await noticeOf(person);
    assert.equal(notice.actor.id, a.id);
    assert.equal(notice.actor.agent, "Dot");
    assert.equal(notice.actor.cloudAgent?.id, dot.id);
  }
  assert.equal(await noticeOf(b), undefined);
});
