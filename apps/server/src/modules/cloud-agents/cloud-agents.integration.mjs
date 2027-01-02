import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { openDatabase } from "@work-system/db/connection";
import { members, models, workspaces } from "@work-system/db/schema/account";
import { agentMentionReplies } from "@work-system/db/schema/agent-mention-replies";
import { cloudAgents } from "@work-system/db/schema/cloud-agents";
import { channelMembers, channels } from "@work-system/db/schema/conversations";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { listenToCommands } from "../../../test/command-http.fixture.mjs";
import { signup } from "../../../test/directory-session.fixture.mjs";
import { makeRegistry } from "../../commands.ts";
import { cliScript } from "./cli.ts";
import { cloudAgentRole } from "./index.ts";

const run = promisify(execFile);

test("P-249: admin permission acts as an Admin and never above the connecting member", () => {
  assert.equal(cloudAgentRole("owner", "admin"), "admin");
  assert.equal(cloudAgentRole("admin", "admin"), "admin");
  assert.equal(cloudAgentRole("member", "admin"), "member");
  assert.equal(cloudAgentRole("owner", "user"), "member");
});

// P-249 phase 1 through HTTP and the CLI the server hands out. The Agent's
// cloud computer is a temporary HOME running the same python3 script.
test("04 9-17: a connected Cloud Agent reads its mention and replies once with its own credential", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-cloud-agent-"));
  const host = await openDatabase(join(dir, "db"));
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { db } = host,
    workspaceId = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "Cloud" });
  const a = await signup(host, "Owner", workspaceId, secret),
    b = await signup(host, "Member", workspaceId, secret);
  await db.update(members).set({ role: "member" }).where(eq(members.id, b.id));
  await db.insert(models).values({
    workspaceId,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const general = randomUUID(),
    self = randomUUID();
  await db.insert(channels).values([
    {
      id: general,
      name: "general",
      creatorId: a.id,
      type: "workspace",
      workspaceId,
    },
    { id: self, name: "Owner", creatorId: a.id, type: "self", workspaceId },
  ]);
  await db.insert(channelMembers).values([
    { channelId: general, userId: a.id },
    { channelId: general, userId: b.id },
    { channelId: self, userId: a.id },
  ]);
  const registry = makeRegistry();
  const { invoke, origin } = await listenToCommands(t, db, registry, secret);

  const cli = join(dir, "work-system");
  await writeFile(cli, cliScript, { mode: 0o755 });
  const agentHome = join(dir, "agent-home");
  async function agent(args, stdin) {
    const child = run("python3", [cli, ...args], {
      env: { PATH: process.env.PATH, HOME: agentHome },
    });
    if (stdin !== undefined) child.child.stdin.end(stdin);
    try {
      return JSON.parse((await child).stdout);
    } catch (error) {
      if (!error.stderr) throw error;
      throw Object.assign(new Error(error.stderr), {
        code: JSON.parse(error.stderr).error.code,
      });
    }
  }

  // Only Owners and Admins lend admin permission. Aliases are unique in any case.
  await assert.rejects(
    invoke(b, "cloudAgent.create", {
      service: "chatgpt_dot",
      alias: "Helper",
      permission: "admin",
    }),
    { status: 403 },
  );
  const created = await invoke(a, "cloudAgent.create", {
    service: "chatgpt_dot",
    alias: "Dot",
  });
  assert.equal(created.agent.status, "pending");
  assert.equal(created.connection.publicUrl, null);
  assert.equal(created.connection.instructions, null);
  await assert.rejects(
    invoke(b, "cloudAgent.create", { service: "chatgpt_dot", alias: "dot" }),
    { status: 409 },
  );
  await assert.rejects(
    invoke(b, "cloudAgent.disconnect", { id: created.agent.id }),
    { status: 404 },
  );
  const [stored] = await db
    .select()
    .from(cloudAgents)
    .where(eq(cloudAgents.id, created.agent.id));
  assert.notEqual(stored.connectCodeHash, created.connection.code);

  // An expired code fails. A fresh one connects once.
  const expired = await invoke(a, "cloudAgent.reconnect", {
    id: created.agent.id,
  });
  await db
    .update(cloudAgents)
    .set({ connectCodeExpiresAt: new Date(Date.now() - 1000).toISOString() })
    .where(eq(cloudAgents.id, created.agent.id));
  await assert.rejects(agent(["connect", origin, expired.connection.code]), {
    code: "not_found",
  });
  const { connection } = await invoke(a, "cloudAgent.reconnect", {
    id: created.agent.id,
  });
  const connected = await agent(["connect", origin, connection.code]);
  assert.equal(connected.agent.alias, "Dot");
  assert.equal(connected.credential, undefined);
  await assert.rejects(agent(["connect", origin, connection.code]), {
    code: "not_found",
  });
  const listed = await invoke(b, "cloudAgent.list", {});
  assert.deepEqual(
    listed.agents.map((x) => [x.alias, x.status, x.memberId]),
    [["Dot", "connected", a.id]],
  );
  // A member credential is never accepted for the Agent's commands.
  await assert.rejects(invoke(a, "cloudAgent.listMentions", {}), {
    status: 404,
  });
  assert.deepEqual((await agent(["mentions"])).mentions, []);

  const mention = `[@Dot](agent://${created.agent.id})`;
  const root = await invoke(a, "thread.create", {
    channelId: general,
    body: "Launch plan: ship on Friday.",
  });
  const asked = await invoke(b, "thread.create", {
    channelId: general,
    parentThreadId: root.id,
    body: `${mention} can you summarize this?`,
  });
  const hidden = await invoke(a, "thread.create", {
    channelId: general,
    parentThreadId: root.id,
    body: "owner-only private note",
    visibility: "private",
  });
  const { mentions } = await agent(["mentions"]);
  assert.equal(mentions.length, 1);
  assert.equal(mentions[0].threadId, asked.id);
  assert.equal(mentions[0].mentionedBy.id, b.id);
  const context = await agent(["context", mentions[0].requestId]);
  assert.match(context.context, /ship on Friday/);
  assert.doesNotMatch(context.context, /owner-only private note/);
  assert.ok(!context.context.includes(hidden.id));
  assert.deepEqual(context.replyTargets, [
    { parentThreadId: root.id, position: "same_discussion" },
    { parentThreadId: asked.id, position: "below_mention" },
  ]);
  await assert.rejects(
    agent(["reply", mentions[0].requestId, "--parent", hidden.id], "No"),
    { code: "invalid_input" },
  );

  // A retried reply returns the same post, continuing the discussion.
  const first = await agent(
    ["reply", mentions[0].requestId, "--parent", root.id],
    "Ship on Friday.",
  );
  const again = await agent(
    ["reply", mentions[0].requestId, "--parent", root.id],
    "Ship on Friday.",
  );
  assert.equal(again.id, first.id);
  assert.equal(first.parentThreadId, root.id);
  const { thread: seen } = await invoke(b, "thread.get", {
    threadId: first.id,
  });
  assert.equal(seen.authorAgent, "Dot");
  assert.equal(seen.authorCloudAgent?.id, created.agent.id);
  assert.deepEqual((await agent(["mentions"])).mentions, []);

  // A member continues the same discussion without repeating the mention.
  // The mention was in a sibling, and the Agent has already answered it.
  const other = await invoke(a, "thread.create", {
    channelId: general,
    body: "Separate discussion about an invoice.",
  });
  await invoke(b, "thread.create", {
    parentThreadId: other.id,
    body: "Please send the invoice tomorrow.",
  });
  const follow = await invoke(b, "thread.create", {
    channelId: general,
    parentThreadId: root.id,
    body: "Please react to my first question with a thumbs up.",
  });
  const [next, extra] = (await agent(["mentions"])).mentions;
  assert.equal(next?.threadId, follow.id);
  assert.equal(next.followUp, true);
  assert.equal(extra, undefined);
  const conversation = await agent(["context", next.requestId]);
  assert.equal(conversation.followUp, true);
  assert.match(conversation.context, /thumbs up/);
  assert.match(conversation.context, /can you summarize this/);
  assert.ok(conversation.context.includes(asked.id));
  assert.doesNotMatch(conversation.context, /owner-only private note|invoice/);
  await agent(["react", asked.id, "👍"]);
  await agent(["done", next.requestId]);
  await agent(["done", next.requestId]);
  const original = (await invoke(b, "thread.get", { threadId: asked.id }))
    .thread;
  assert.equal(original.reactions[0].emoji, "👍");
  assert.equal(original.reactions[0].count, 1);
  assert.equal((await agent(["context", next.requestId])).completed, true);
  await assert.rejects(agent(["reply", next.requestId], "Late duplicate"), {
    code: "not_found",
  });
  assert.deepEqual((await agent(["mentions"])).mentions, []);

  // Another level of replies can be handled silently, then answered normally.
  const aside = await invoke(a, "thread.create", {
    parentThreadId: first.id,
    body: "Thanks, I have everything I need.",
  });
  const pending = (await agent(["mentions"])).mentions;
  assert.deepEqual(
    pending.map((item) => item.threadId),
    [aside.id],
  );
  await agent(["done", pending[0].requestId]);
  const question = await invoke(a, "thread.create", {
    parentThreadId: aside.id,
    body: "Actually, which day did we agree on?",
  });
  const [againPending] = (await agent(["mentions"])).mentions;
  assert.equal(againPending.threadId, question.id);
  await agent(["context", againPending.requestId]);
  const answer = await agent(
    ["reply", againPending.requestId, "--parent", aside.id],
    "Friday.",
  );
  assert.equal(answer.parentThreadId, aside.id);
  assert.deepEqual((await agent(["mentions"])).mentions, []);

  // In the connecting member's own chat the Agent reads only that thread.
  await invoke(a, "thread.create", {
    channelId: self,
    body: "unrelated self note",
  });
  const own = await invoke(a, "thread.create", {
    channelId: self,
    body: `${mention} draft a reply to Sam`,
  });
  const [ownMention] = (await agent(["mentions"])).mentions;
  assert.equal(ownMention.threadId, own.id);
  const ownContext = await agent(["context", ownMention.requestId]);
  assert.match(ownContext.context, /draft a reply to Sam/);
  assert.doesNotMatch(ownContext.context, /unrelated self note/);

  // Disconnecting revokes the credential and cancels waiting mentions.
  await invoke(a, "cloudAgent.disconnect", { id: created.agent.id });
  await assert.rejects(agent(["mentions"]), { code: "unauthorized" });
  const [cancelled] = await db
    .select()
    .from(agentMentionReplies)
    .where(eq(agentMentionReplies.requestId, ownMention.requestId));
  assert.ok(cancelled.cancelledAt);
  assert.equal(
    (await invoke(b, "thread.get", { threadId: first.id })).thread.authorAgent,
    "Dot",
  );

  // A disconnected Agent leaves the list and frees its alias. It can't be
  // renamed or connected again, and its posts keep the name they were written with.
  const remaining = await invoke(a, "cloudAgent.list", {});
  assert.equal(
    remaining.agents.some((row) => row.id === created.agent.id),
    false,
  );
  await assert.rejects(
    invoke(a, "cloudAgent.reconnect", { id: created.agent.id }),
    { status: 404 },
  );
  await assert.rejects(
    invoke(a, "cloudAgent.update", { id: created.agent.id, alias: "Dotty" }),
    { status: 404 },
  );
  const replacement = await invoke(b, "cloudAgent.create", {
    service: "chatgpt_dot",
    alias: "dot",
  });
  assert.notEqual(replacement.agent.id, created.agent.id);
  await assert.rejects(
    invoke(a, "cloudAgent.create", { service: "chatgpt_dot", alias: "Dot" }),
    { status: 409 },
  );
  assert.equal(
    (await invoke(b, "thread.get", { threadId: first.id })).thread.authorAgent,
    "Dot",
  );
});

// P-249 phase 2 for conversations (01): with its own credential the Agent
// starts threads, shares and reacts where it can be called, once per key, and
// members see it as the author or actor (T-07).
test("04 9-17 / 01 T-07·V-12: a Cloud Agent posts, shares and reacts only where it can be called", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-cloud-agent-actions-"));
  const host = await openDatabase(join(dir, "db"));
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { db } = host,
    workspaceId = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "Cloud" });
  const a = await signup(host, "Owner", workspaceId, secret),
    b = await signup(host, "Member", workspaceId, secret);
  await db.update(members).set({ role: "member" }).where(eq(members.id, b.id));
  await db.insert(models).values({
    workspaceId,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const channel = async (type, name, people, extra = {}) => {
    const id = randomUUID();
    await db
      .insert(channels)
      .values({ id, name, creatorId: a.id, type, workspaceId, ...extra });
    await db
      .insert(channelMembers)
      .values(people.map((person) => ({ channelId: id, userId: person.id })));
    return id;
  };
  const general = await channel("workspace", "general", [a, b]);
  const self = await channel("self", "Owner", [a]);
  const dm = await channel("dm", "dm", [a, b]);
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
  const secretChannel = await channel("project", "secret", [a, b], {
    projectId,
  });
  const registry = makeRegistry();
  const { invoke, origin } = await listenToCommands(t, db, registry, secret);

  const cli = join(dir, "work-system");
  await writeFile(cli, cliScript, { mode: 0o755 });
  const agentHome = join(dir, "agent-home");
  async function agent(args, stdin = "") {
    const child = run("python3", [cli, ...args], {
      env: { PATH: process.env.PATH, HOME: agentHome },
    });
    child.child.stdin.end(stdin);
    try {
      return JSON.parse((await child).stdout);
    } catch (error) {
      if (!error.stderr) throw error;
      throw Object.assign(new Error(error.stderr), {
        code: JSON.parse(error.stderr).error.code,
      });
    }
  }
  const created = await invoke(a, "cloudAgent.create", {
    service: "chatgpt_dot",
    alias: "Dot",
  });
  const dot = created.agent.id;
  await agent(["connect", origin, created.connection.code]);
  // A second connected Agent, to show the Agent's own post calls none (P-253).
  const [echo] = await db
    .insert(cloudAgents)
    .values({
      workspaceId,
      memberId: b.id,
      service: "chatgpt_dot",
      alias: "Echo",
      status: "connected",
    })
    .returning();

  // A top-level thread: the same --id posts once, and B reads Dot as its author.
  const body = `Weekly summary for [@Member](member://${b.id}) and [@Echo](agent://${echo.id})`;
  const postId = randomUUID();
  const posted = await agent(["post", general, "--id", postId], body);
  const retried = await agent(["post", general, "--id", postId], body);
  assert.equal(posted.id, postId);
  assert.equal(retried.id, postId);
  const { thread: seen } = await invoke(b, "thread.get", { threadId: postId });
  assert.equal(seen.parentThreadId, null);
  assert.equal(seen.authorAgent, "Dot");
  assert.equal(seen.authorCloudAgent?.id, dot);
  assert.equal(
    (
      await db
        .select()
        .from(agentMentionReplies)
        .where(eq(agentMentionReplies.threadId, postId))
    ).length,
    0,
  );
  const mentioned = (await invoke(b, "notification.list", {})).find(
    (note) => note.thread.id === postId,
  );
  assert.equal(mentioned?.actor.cloudAgent?.id, dot);
  assert.equal(mentioned?.actor.agent, "Dot");

  // Places it can't be called refuse its posts.
  for (const where of [dm, secretChannel])
    await assert.rejects(agent(["post", where], "Hello"), {
      code: "forbidden",
    });

  // channels lists exactly the places it can post to (P-265): joined public
  // channels, public project channels its connector can post in, and the
  // connector's chat. Never a private project, a DM, another member's chat,
  // an archived channel, an unjoined channel or a project its connector
  // hasn't joined.
  const openProjectId = randomUUID();
  await db.insert(projects).values({
    id: openProjectId,
    workspaceId,
    name: "Design",
    identifier: "DES",
    repository: "fixture/design",
    repositoryId: "design-fixture",
    defaultBranch: "main",
    visibility: "public",
  });
  const design = await channel("project", "design", [a], {
    projectId: openProjectId,
  });
  // Until the connector joins the project, Design is not offered.
  const openFor = async () =>
    (await agent(["channels"])).channels.map((c) => c.id);
  assert.ok(!(await openFor()).includes(design));
  await db
    .insert(projectMembers)
    .values({ projectId: openProjectId, userId: a.id, role: "member" });
  await db.insert(repositoryGrants).values({
    projectId: openProjectId,
    memberId: a.id,
    login: a.id,
    state: "granted",
  });
  await channel("self", "Member", [b], { creatorId: b.id });
  await channel("workspace", "old", [a, b], { archived: true });
  await channel("workspace", "random", [b]);
  await channel("group_dm", "group", [a, b]);
  const listed = await agent(["channels"]);
  assert.deepEqual(
    [...listed.channels].sort((x, y) => x.id.localeCompare(y.id)),
    [
      { id: general, name: "general", type: "workspace" },
      { id: self, name: "Owner", type: "self" },
      {
        id: design,
        name: "design",
        type: "project",
        project: { id: openProjectId, name: "Design" },
      },
    ].sort((x, y) => x.id.localeCompare(y.id)),
  );
  const designPost = await agent(["post", design], "Summary for design");
  assert.equal(
    (await invoke(a, "thread.get", { threadId: designPost.id })).thread
      .channelId,
    design,
  );
  // Members can't call the Agent's command with their own session.
  await assert.rejects(invoke(a, "cloudAgent.listChannels", {}));

  // A reaction is Dot's own: a retry adds nothing, the connector is told,
  // and Dot is the actor.
  const root = await invoke(a, "thread.create", {
    channelId: general,
    body: "Release plan: Friday.",
  });
  await agent(["react", root.id, "👍"]);
  await agent(["react", root.id, "👍"]);
  await invoke(b, "reaction.add", { threadId: root.id, emoji: "👍" });
  const reacted = (await invoke(a, "thread.get", { threadId: root.id })).thread;
  const counts = (reactions) =>
    reactions.map(({ emoji, count, mine }) => ({ emoji, count, mine }));
  assert.deepEqual(counts(reacted.reactions), [
    { emoji: "👍", count: 2, mine: false },
  ]);
  const reactionNote = (await invoke(a, "notification.list", {})).find(
    (note) => note.type === "reaction" && note.thread.id === root.id,
  );
  assert.ok(reactionNote);
  await agent(["unreact", root.id, "👍"]);
  assert.deepEqual(
    counts(
      (await invoke(b, "thread.get", { threadId: root.id })).thread.reactions,
    ),
    [{ emoji: "👍", count: 1, mine: true }],
  );
  await invoke(b, "reaction.remove", { threadId: root.id, emoji: "👍" });
  await agent(["react", root.id, "🎉"]);
  const dotReaction = (await invoke(a, "notification.list", {})).find(
    (note) => note.type === "reaction" && note.thread.id === root.id,
  );
  assert.equal(dotReaction?.actor.cloudAgent?.id, dot);
  assert.equal(dotReaction?.actor.agent, "Dot");

  // A share: the same --id shares once, into its connector's chat too.
  const shareId = randomUUID();
  const shared = await agent(
    ["share", root.id, general, "--id", shareId],
    "Worth a look",
  );
  const sharedAgain = await agent(
    ["share", root.id, general, "--id", shareId],
    "Worth a look",
  );
  assert.equal(shared.id, shareId);
  assert.equal(sharedAgain.id, shareId);
  const shares = await invoke(b, "thread.listShares", { threadId: root.id });
  assert.deepEqual(
    shares.map((share) => [share.id, share.authorCloudAgent?.id]),
    [[shareId, dot]],
  );
  const shareNote = (await invoke(a, "notification.list", {})).find(
    (note) => note.type === "share",
  );
  assert.equal(shareNote?.actor.cloudAgent?.id, dot);
  await agent(["share", root.id, self]);
  await assert.rejects(agent(["share", root.id, dm]), { code: "forbidden" });
  await assert.rejects(agent(["share", root.id, secretChannel]), {
    code: "forbidden",
  });

  // Posts it can't read, in a DM, a private project or Private, read as missing.
  const inDm = await invoke(a, "thread.create", { channelId: dm, body: "DM" });
  const inProject = await invoke(a, "thread.create", {
    channelId: secretChannel,
    body: "Secret plan",
  });
  const privatePost = await invoke(a, "thread.create", {
    channelId: general,
    body: "Only mine",
    visibility: "private",
  });
  for (const hidden of [inDm, inProject, privatePost]) {
    await assert.rejects(agent(["react", hidden.id, "👍"]), {
      code: "not_found",
    });
    await assert.rejects(agent(["share", hidden.id, general]), {
      code: "not_found",
    });
  }
  // Only plain top-level public posts; replies go through its mention request.
  const credential = JSON.parse(
    await readFile(join(agentHome, ".work-system", "agent.json"), "utf8"),
  ).credential;
  const create = (input, name = "thread.create") =>
    fetch(`${origin}/api/commands/${name}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${credential}`,
      },
      body: JSON.stringify(input),
    });
  for (const [name, fields] of [
    ["pullRequest.createFromThread", { pull_request: { draft: true } }],
    ["review.createFromThread", { review: { verdict: "comment" } }],
  ]) {
    const result = await create({ threadId: privatePost.id, ...fields }, name);
    assert.equal(result.status, 404);
    assert.equal((await result.json()).error.code, "not_found");
  }
  const response = await create({
    channelId: general,
    parentThreadId: root.id,
    body: "Reply without a mention",
  });
  assert.equal(response.status, 403);
  // A data pull request review checks the post first (P-260): one it can't
  // read is missing, and a review carries nothing else.
  const review = { verdict: "comment", data_version: 1 };
  assert.equal(
    (
      await create({
        id: randomUUID(),
        parentThreadId: inProject.id,
        body: "Looks fine",
        review,
      })
    ).status,
    404,
  );
  const withExtras = await create({
    id: randomUUID(),
    parentThreadId: root.id,
    body: "Looks fine",
    review,
    visibility: "private",
  });
  assert.equal(withExtras.status, 403);
  assert.equal(
    (await withExtras.json()).error.message,
    "Cloud agents can only review a pull request here.",
  );
});
