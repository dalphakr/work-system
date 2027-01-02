import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, models, workspaces } from "@work-system/db/schema/account";
import { agentMentionReplies } from "@work-system/db/schema/agent-mention-replies";
import { channelMembers, channels } from "@work-system/db/schema/conversations";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { projectAgentCommands } from "@work-system/protocol/projects";
import { eq } from "drizzle-orm";
import { listenToCommands } from "../../../test/command-http.fixture.mjs";
import { signup } from "../../../test/directory-session.fixture.mjs";
import { makeRegistry } from "../../commands.ts";

const missing = { status: 404, code: "not_found" };
const forbidden = { status: 403, code: "forbidden" };

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "ws-private-project-agent-"));
  const host = await openDatabase(join(dir, "db"));
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { db } = host;
  const workspaceId = randomUUID();
  const secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "Cloud" });
  const owner = await signup(host, "Owner", workspaceId, secret);
  const connector = await signup(host, "Connector", workspaceId, secret);
  await db
    .update(members)
    .set({ role: "owner" })
    .where(eq(members.id, owner.id));
  await db
    .update(members)
    .set({ role: "member" })
    .where(eq(members.id, connector.id));
  const { invoke, origin } = await listenToCommands(
    t,
    db,
    makeRegistry(),
    secret,
  );
  await db.insert(models).values({
    workspaceId,
    creatorId: owner.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: origin,
    secret: "",
    keyLast4: "",
  });

  async function privateProject(identifier) {
    const projectId = randomUUID();
    const channelId = randomUUID();
    await db.insert(projects).values({
      id: projectId,
      workspaceId,
      name: identifier,
      identifier,
      repository: `fixture/${identifier}`,
      repositoryId: projectId,
      defaultBranch: "main",
      visibility: "private",
    });
    await db
      .insert(projectMembers)
      .values({ projectId, userId: owner.id, role: "owner" });
    await db.insert(repositoryGrants).values({
      projectId,
      memberId: owner.id,
      login: "owner",
      state: "granted",
    });
    await db.insert(channels).values({
      id: channelId,
      workspaceId,
      projectId,
      name: "general",
      type: "project",
      isDefault: true,
      creatorId: owner.id,
    });
    await db.insert(channelMembers).values({ channelId, userId: owner.id });
    return { projectId, channelId };
  }

  async function request(name, input, token) {
    const response = await fetch(`${origin}/api/commands/${name}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token && { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(input),
    });
    const result = await response.json();
    if (!response.ok)
      throw Object.assign(new Error(result.error.message), {
        code: result.error.code,
        status: response.status,
      });
    return result;
  }

  async function connect(who, alias, permission = "user") {
    const { connection } = await invoke(who, "cloudAgent.create", {
      service: "chatgpt_dot",
      alias,
      permission,
    });
    const { agent, credential } = await request("cloudAgent.connect", {
      code: connection.code,
    });
    const call = (name, input) => request(name, input, credential);
    return {
      id: agent.id,
      mention: `[@${alias}](agent://${agent.id})`,
      call,
      mentions: async () =>
        (await call("cloudAgent.listMentions", {})).mentions,
      read: (requestId) => call("cloudAgent.getMentionContext", { requestId }),
      reply: (requestId, body) =>
        call("thread.replyToAgentMention", { requestId, body }),
      post: (channelId) =>
        call("thread.create", { channelId, body: "Status update" }),
      channels: async () =>
        (await call("cloudAgent.listChannels", {})).channels.map((c) => c.id),
    };
  }
  return { db, invoke, owner, connector, privateProject, connect };
}

async function onlyMention(agent, post) {
  const mentions = await agent.mentions();
  assert.deepEqual(
    mentions.map((m) => m.threadId),
    [post.id],
  );
  return mentions[0].requestId;
}

test("a Cloud Agent's existing token follows its own private project invitations, role and removal", async (t) => {
  const { db, invoke, owner, connector, privateProject, connect } =
    await fixture(t);
  const { projectId, channelId } = await privateProject("SEC");
  const other = await privateProject("LAB");
  const dot = await connect(connector, "Dot");
  const echo = await connect(connector, "Echo");
  const uninvited = await connect(owner, "Scout", "admin");
  const target = { projectId, cloudAgentId: dot.id };
  const manage = (command, input) => invoke(owner, command.name, input);
  const post = (body, extra = {}) =>
    invoke(owner, "thread.create", { channelId, body, ...extra });
  const mentionable = async () =>
    (await invoke(owner, "channel.mentionableAgents", { channelId })).map(
      (a) => a.id,
    );

  // Scout's connector owns the project and has repository access.
  // Even with workspace admin permission, Scout cannot use that membership.
  const root = await post(`${uninvited.mention} Launch moves to Friday.`);
  assert.deepEqual(await uninvited.mentions(), []);
  assert.deepEqual(await uninvited.channels(), []);
  await assert.rejects(uninvited.post(channelId), forbidden);
  await assert.rejects(
    uninvited.call("reaction.add", { threadId: root.id, emoji: "👍" }),
    missing,
  );

  // Two invited Agents share a connector outside the project. Each receipt
  // belongs to one Agent even when both can read the discussion.
  await manage(projectAgentCommands.invite, target);
  await manage(projectAgentCommands.invite, {
    projectId,
    cloudAgentId: echo.id,
  });
  assert.deepEqual(await mentionable(), [dot.id, echo.id]);
  assert.deepEqual(await dot.channels(), [channelId]);
  const question = await post(`${dot.mention} When do we launch?`, {
    parentThreadId: root.id,
  });
  await post(`${dot.mention} Confidential budget`, {
    parentThreadId: root.id,
    visibility: "private",
  });
  const separate = await post(`${echo.mention} Review the checklist.`);
  const requestId = await onlyMention(dot, question);
  const echoRequest = await onlyMention(echo, separate);
  await assert.rejects(dot.read(echoRequest), missing);
  await assert.rejects(dot.reply(echoRequest, "Wrong recipient"), missing);
  await assert.rejects(uninvited.read(requestId), missing);
  const { context } = await dot.read(requestId);
  assert.match(context, /Launch moves to Friday/);
  assert.doesNotMatch(context, /Confidential budget/);
  const reply = await dot.reply(requestId, "Friday.");
  const { thread } = await invoke(owner, "thread.get", { threadId: reply.id });
  assert.equal(thread.parentThreadId, question.id);
  assert.equal(thread.authorCloudAgent?.id, dot.id);
  assert.equal((await dot.post(channelId)).authorCloudAgent?.id, dot.id);

  // The same user-permission token can request approval only after promotion.
  const archive = await post(`${dot.mention} Ask to archive this project.`);
  const action = {
    id: randomUUID(),
    requestId: await onlyMention(dot, archive),
    action: { kind: "project.archive", projectId },
    reason: "Launch complete",
    body: "Please confirm archiving.",
  };
  await assert.rejects(dot.call("cloudAgent.requestAction", action), forbidden);
  await manage(projectAgentCommands.setRole, { ...target, role: "admin" });
  assert.equal(
    (await dot.call("cloudAgent.requestAction", action)).status,
    "pending",
  );
  await assert.rejects(
    dot.call("projects.issue.create", { channelId, body: "Track launch" }),
    {
      status: 403,
      code: "repository_access_pending",
    },
  );
  await assert.rejects(dot.post(other.channelId), forbidden);
  await assert.rejects(
    invoke(connector, "thread.get", { threadId: reply.id }),
    missing,
  );
  assert.deepEqual(
    await db
      .select()
      .from(projectMembers)
      .where(eq(projectMembers.userId, connector.id)),
    [],
  );
  assert.deepEqual(
    await db
      .select()
      .from(repositoryGrants)
      .where(eq(repositoryGrants.memberId, connector.id)),
    [],
  );

  // Read an unanswered mention before removal. A completed receipt also
  // cannot be reused to fetch private context after the invitation ends.
  await manage(projectAgentCommands.invite, {
    projectId: other.projectId,
    cloudAgentId: dot.id,
  });
  const followUp = await post(`${dot.mention} Check the final date.`);
  const pending = await onlyMention(dot, followUp);
  assert.equal((await dot.read(pending)).threadId, followUp.id);
  await manage(projectAgentCommands.remove, target);
  await assert.rejects(dot.read(pending), missing);
  await assert.rejects(dot.read(requestId), missing);
  await assert.rejects(dot.reply(pending, "Too late"), missing);
  await assert.rejects(dot.post(channelId), forbidden);
  assert.deepEqual(await mentionable(), [echo.id]);
  const later = await post(`${dot.mention} ${echo.mention} Any updates?`);
  assert.deepEqual(
    await db
      .select({ id: agentMentionReplies.agentId })
      .from(agentMentionReplies)
      .where(eq(agentMentionReplies.threadId, later.id)),
    [{ id: echo.id }],
  );
  assert.deepEqual(await dot.mentions(), []);
  assert.deepEqual(await dot.channels(), [other.channelId]);
  assert.equal((await dot.post(other.channelId)).authorCloudAgent?.id, dot.id);

  await db
    .update(members)
    .set({ active: false })
    .where(eq(members.id, connector.id));
  await assert.rejects(dot.post(other.channelId), {
    status: 401,
    code: "unauthorized",
  });
});
