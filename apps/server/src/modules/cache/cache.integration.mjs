import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  delegatedSessions,
  members,
  models,
  session,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import { channelContexts } from "@work-system/db/schema/context";
import { channelMembers } from "@work-system/db/schema/conversations";
import {
  projectIssues,
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { and, eq } from "drizzle-orm";
import { execute, makeRegistry } from "../../commands.ts";
import { context } from "../../context.ts";
import { postThread } from "../conversations/threads.ts";

test("cache.exportChannel and cache.listChanges follow 04 13-10~13-12 with two members, visibility, shared_from, and revocation", {
  timeout: 150000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws cache "));
  const old = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const connection = await openDatabase(dir);
  const db = connection.db;
  t.after(async () => {
    await connection.close();
    await rm(dir, { recursive: true, force: true });
    if (old === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = old;
  });

  const reg = makeRegistry();
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Cache Workspace" })
    .returning();
  const owner = {
    workspaceId: workspace.id,
    memberId: randomUUID(),
    role: "owner",
  };
  const memberB = {
    workspaceId: workspace.id,
    memberId: randomUUID(),
    role: "member",
  };

  const memberC = { ...memberB, memberId: randomUUID() };
  for (const [person, name] of [
    [owner, "Alice Owner"],
    [memberB, "Bob Member"],
    [memberC, "Carol Member"],
  ]) {
    await db.insert(user).values({
      id: person.memberId,
      name,
      email: `${person.memberId}@example.test`,
    });
    await db.insert(members).values({
      id: person.memberId,
      workspaceId: workspace.id,
      role: person.role,
    });
  }

  const call = (who, name, input) =>
    db.transaction((tx) => reg.commands.get(name).run(input, context(tx, who)));
  const post = (who, channelId, body, extra = {}) =>
    db.transaction((tx) =>
      postThread(context(tx, who), { channelId, body, ...extra }),
    );

  // Create public workspace channel #general, DM, self chat, and public/private projects.
  const general = await call(owner, "channel.create", { name: "general" });
  await call(memberB, "channel.join", { channelId: general.id });

  const selfChat = await call(owner, "dm.open", { memberId: owner.memberId });
  const dmChat = await call(owner, "dm.open", {
    memberId: memberB.memberId,
  });

  const [pubProj] = await db
    .insert(projects)
    .values({
      id: randomUUID(),
      workspaceId: workspace.id,
      name: "Project Alpha",
      identifier: "PRA",
      repository: "org/alpha",
      repositoryId: "repo-alpha",
      defaultBranch: "main",
      visibility: "public",
    })
    .returning();
  const [privProj] = await db
    .insert(projects)
    .values({
      id: randomUUID(),
      workspaceId: workspace.id,
      name: "Secret Beta",
      identifier: "SEC",
      repository: "org/beta",
      repositoryId: "repo-beta",
      defaultBranch: "main",
      visibility: "private",
    })
    .returning();

  for (const proj of [pubProj, privProj]) {
    await db.insert(projectMembers).values([
      { projectId: proj.id, userId: owner.memberId, role: "owner" },
      { projectId: proj.id, userId: memberB.memberId, role: "member" },
    ]);
    await db.insert(repositoryGrants).values([
      {
        projectId: proj.id,
        memberId: owner.memberId,
        login: "alice-owner",
        state: "granted",
      },
      {
        projectId: proj.id,
        memberId: memberB.memberId,
        login: "bob-member",
        state: "granted",
      },
    ]);
  }

  const pubCh = await call(owner, "channel.create", {
    name: "dev",
    projectId: pubProj.id,
  });
  await call(memberB, "channel.join", { channelId: pubCh.id });

  const privCh = await call(owner, "channel.create", {
    name: "secret-room",
    projectId: privProj.id,
  });
  await call(memberB, "channel.join", { channelId: privCh.id });

  // File comment channel under Project Alpha
  const { channelId: fileChId } = await call(owner, "fileChannel.ensure", {
    projectId: pubProj.id,
    path: "docs/guide.md",
  });
  await call(owner, "thread.create", {
    channelId: fileChId,
    file: { projectId: pubProj.id, path: "docs/guide.md" },
    body: "File comment on guide",
  });

  // A member-authored channel note can have no automatic source IDs.
  await db.insert(channelContexts).values({
    channelId: general.id,
    summary: "Team discussed Tuesday dashboard launch.",
    editedBy: owner.memberId,
    coveredUntil: new Date("2026-12-06T12:00:00.000Z"),
    updatedAt: new Date("2026-12-06T12:05:00.000Z"),
    state: "ready",
  });

  // Posts in #general:
  // 1. Public root + AI thread reply + agent answer + private root by owner
  const pubRoot = await post(owner, general.id, "Kickoff post");
  const aiRoot = await post(owner, general.id, "AI summary", {
    parentThreadId: pubRoot.id,
    isPrivate: true,
    agentPostKind: "thread",
  });
  const aiAnswer = await post(
    owner,
    general.id,
    "<details><summary>Work summary</summary>\n\nSECRET LOG\n\n</details>\n\nClean answer body",
    {
      parentThreadId: aiRoot.id,
      isPrivate: true,
      agentPostKind: "answer",
      authorAgent: "Codex GPT-5",
    },
  );
  // 2. Deleted root with visible reply -> placeholder (deleted: true, body: "")
  const deletedParent = await post(owner, general.id, "To be deleted parent");
  const keptReply = await post(
    memberB,
    general.id,
    "Reply keeping parent alive",
    {
      parentThreadId: deletedParent.id,
    },
  );
  await call(owner, "thread.delete", { threadId: deletedParent.id });
  // 3. Deleted standalone post -> omitted completely
  const deletedAlone = await post(owner, general.id, "Deleted alone");
  await call(owner, "thread.delete", { threadId: deletedAlone.id });

  // Issue in Project Alpha
  const issueThread = await post(owner, pubCh.id, "Fix login bug");
  await db.insert(projectIssues).values({
    threadId: issueThread.id,
    projectId: pubProj.id,
    number: 1,
    title: "Fix login bug",
    status: "in_progress",
  });

  // Original in Secret Beta, shared into #general
  const secretOrigin = await post(owner, privCh.id, "Top secret launch plan");
  const sharedInGeneral = await call(owner, "thread.share", {
    threadId: secretOrigin.id,
    channelId: general.id,
    body: "Sharing into general",
  });

  // 1. Test cache.exportChannel pagination & exact fields for Owner A
  const page1 = await call(owner, "cache.exportChannel", {
    channelId: general.id,
    limit: 3,
  });
  assert.equal(page1.channel.id, general.id);
  assert.equal(page1.channel.name, "general");
  assert.equal(page1.channel.type, "workspace");
  assert.equal(
    page1.context?.summary,
    "Team discussed Tuesday dashboard launch.",
  );
  assert.equal(page1.posts.length, 3);
  assert.ok(page1.nextCursor);

  const page2 = await call(owner, "cache.exportChannel", {
    channelId: general.id,
    cursor: page1.nextCursor,
    limit: 50,
  });
  assert.equal(page2.nextCursor, null);
  const allOwnerGeneral = [...page1.posts, ...page2.posts];
  const byId = new Map(allOwnerGeneral.map((e) => [e.post.id, e]));

  assert.equal(
    byId.has(deletedAlone.id),
    false,
    "standalone deleted post omitted",
  );
  assert.equal(byId.get(deletedParent.id)?.post.deleted, true);
  assert.equal(byId.get(deletedParent.id)?.post.body, "");
  assert.equal(byId.get(aiRoot.id)?.post.ai_thread_id, aiRoot.id);
  assert.equal(byId.get(aiAnswer.id)?.post.ai_thread_id, aiRoot.id);
  assert.equal(byId.get(aiAnswer.id)?.post.agent, "Codex GPT-5");
  assert.equal(byId.get(aiAnswer.id)?.post.body, "Clean answer body");
  assert.equal(byId.get(sharedInGeneral.id)?.post.shared_from, secretOrigin.id);

  // Verify `body` is strictly last key in serialized JSONL line (04 13-10)
  const keys = Object.keys(byId.get(pubRoot.id).post);
  assert.equal(keys.at(-1), "body");

  // 2. Member B does NOT see owner's Private AI posts, DOES see shared_from while in privProj
  const memberBExport = await call(memberB, "cache.exportChannel", {
    channelId: general.id,
  });
  const bIds = new Set(memberBExport.posts.map((e) => e.post.id));
  assert.equal(bIds.has(aiRoot.id), false);
  assert.equal(bIds.has(aiAnswer.id), false);
  assert.equal(
    memberBExport.posts.find((e) => e.post.id === sharedInGeneral.id)?.post
      .shared_from,
    secretOrigin.id,
  );

  // 3. Verify folder_name & metadata for self, dm, project issue, and file comment channel
  const selfExport = await call(owner, "cache.exportChannel", {
    channelId: selfChat.id,
  });
  assert.equal(selfExport.channel.folder_name, "self");
  assert.equal(selfExport.channel.type, "self");

  const dmExport = await call(owner, "cache.exportChannel", {
    channelId: dmChat.id,
  });
  assert.equal(dmExport.channel.folder_name, "Bob Member");
  assert.equal(dmExport.channel.type, "dm");

  // The device cache follows membership, not whether a DM is open in the rail.
  const group = await call(owner, "dm.createGroup", {
    memberIds: [memberB.memberId, memberC.memberId],
    name: "Closed group",
    description: "",
  });
  const ids = (actor) => call(actor, "cache.listDirectChannels", {});
  const openIds = async () =>
    (await call(owner, "dm.list", {})).map((row) => row.id);
  for (const channelId of [dmChat.id, group.id])
    await call(owner, "dm.close", { channelId });
  assert.deepEqual(await openIds(), [selfChat.id]);
  assert.deepEqual(
    (await ids(owner)).sort(),
    [selfChat.id, dmChat.id, group.id].sort(),
  );
  assert.ok(!(await ids(memberC)).includes(dmChat.id));
  assert.ok(!(await ids(memberB)).includes(selfChat.id));
  for (const channelId of [dmChat.id, group.id]) {
    const exported = await call(owner, "cache.exportChannel", { channelId });
    assert.equal(exported.channel.id, channelId);
    assert.ok(!(await openIds()).includes(channelId));
    await call(owner, "dm.open", { channelId });
    assert.ok((await openIds()).includes(channelId));
  }
  await call(owner, "dm.close", { channelId: group.id });
  await call(owner, "channel.leave", { channelId: group.id });
  assert.ok(!(await ids(owner)).includes(group.id));
  assert.ok((await ids(memberB)).includes(group.id));
  const revoked = await call(owner, "cache.listChanges", {
    channelIds: [group.id, dmChat.id],
    cursor: dmExport.cursor,
  });
  assert.deepEqual(revoked.revokedChannelIds, [group.id]);
  await assert.rejects(
    call(owner, "cache.exportChannel", { channelId: group.id }),
    (error) => error.status === 404,
  );

  const pubExport = await call(owner, "cache.exportChannel", {
    channelId: pubCh.id,
  });
  assert.deepEqual(pubExport.channel.project, {
    id: pubProj.id,
    name: "Project Alpha",
    identifier: "PRA",
  });
  const issueEntry = pubExport.posts.find((e) => e.post.id === issueThread.id);
  assert.deepEqual(issueEntry?.post.issue, {
    id: "PRA-001",
    status: "In progress",
  });

  const fileExport = await call(owner, "cache.exportChannel", {
    channelId: fileChId,
  });
  assert.equal(fileExport.channel.folder_name, "PRA-docs/guide.md");
  assert.equal(fileExport.channel.type, "file");

  // 4. Test cache.listChanges: new post, rename, context edit, delete last reply, owner private post non-leak, revocation & shared_from flip
  const cursorB = memberBExport.cursor;

  // Owner creates a new public post and a new private post in #general
  const newPublic = await post(owner, general.id, "Dashboard launches Tuesday");
  const ownerSecretPrivate = await post(owner, general.id, "Owner eyes only", {
    isPrivate: true,
  });
  // Rename #general -> #announcements
  await call(owner, "channel.update", {
    channelId: general.id,
    name: "announcements",
  });
  // Delete the last reply under deletedParent -> both reply & deletedParent vanish!
  await call(memberB, "thread.delete", { threadId: keptReply.id });
  // Remove Member B from Secret Beta -> revokes privCh AND flips shared_from to null!
  await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, privProj.id),
        eq(projectMembers.userId, memberB.memberId),
      ),
    );
  await db
    .delete(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, privCh.id),
        eq(channelMembers.userId, memberB.memberId),
      ),
    );

  // Member B calling exportChannel on revoked privCh -> 404 not_found
  await assert.rejects(
    () => call(memberB, "cache.exportChannel", { channelId: privCh.id }),
    (err) => err.code === "not_found",
  );

  const changesB = await call(memberB, "cache.listChanges", {
    channelIds: [general.id, privCh.id],
    cursor: cursorB,
  });
  assert.deepEqual(changesB.revokedChannelIds, [privCh.id]);
  assert.equal(
    changesB.channels.find((c) => c.id === general.id)?.name,
    "announcements",
  );
  assert.ok(
    changesB.upsertPosts.some((e) => e.post.id === newPublic.id),
    "new public post included",
  );
  assert.equal(
    changesB.upsertPosts.some((e) => e.post.id === ownerSecretPrivate.id),
    false,
    "owner private post not in upserts",
  );
  assert.equal(
    changesB.deletedPosts.some((d) => d.id === ownerSecretPrivate.id),
    false,
    "owner private post ID not leaked in deletedPosts",
  );
  assert.ok(
    changesB.deletedPosts.some((d) => d.id === keptReply.id),
    "deleted reply reported",
  );
  assert.ok(
    changesB.deletedPosts.some((d) => d.id === deletedParent.id),
    "deleted parent with no remaining replies removed",
  );
  assert.equal(
    changesB.sharedChanges.find((s) => s.id === sharedInGeneral.id)?.sharedFrom,
    null,
    "shared_from flipped to null after losing access to original",
  );

  // Re-grant Member B access to Secret Beta -> shared_from flips back to secretOrigin.id!
  await db.insert(projectMembers).values({
    projectId: privProj.id,
    userId: memberB.memberId,
    role: "member",
  });
  const changesB2 = await call(memberB, "cache.listChanges", {
    channelIds: [general.id],
    cursor: changesB.cursor,
  });
  assert.equal(
    changesB2.sharedChanges.find((s) => s.id === sharedInGeneral.id)
      ?.sharedFrom,
    secretOrigin.id,
    "shared_from restored when access returns",
  );

  // 5. Rule 9-8: delegated Agent token calling cache.exportChannel / cache.listChanges -> 403 forbidden
  await db.insert(models).values({
    workspaceId: workspace.id,
    creatorId: owner.memberId,
    modelId: "gpt-test",
    alias: "Test Model",
    baseUrl: "http://127.0.0.1:9",
    secret: "test-secret",
    keyLast4: "0000",
    provider: "openai",
  });
  const rawToken = "agent-delegated-token-test";
  const parentSessionId = randomUUID();
  await db.insert(session).values({
    id: parentSessionId,
    userId: owner.memberId,
    token: `sess-${randomUUID()}`,
    expiresAt: new Date(Date.now() + 60_000),
  });
  await db.insert(delegatedSessions).values({
    sessionId: parentSessionId,
    tokenHash: createHash("sha256").update(rawToken).digest("hex"),
    agentId: "conn-1",
    expiresAt: new Date(Date.now() + 60_000),
  });
  for (const [cmd, body] of [
    ["cache.listDirectChannels", {}],
    ["cache.exportChannel", { channelId: general.id }],
    ["cache.listChanges", { channelIds: [general.id], cursor: 0 }],
  ]) {
    const state = {
      origin: "http://127.0.0.1",
      headers: new Headers({ Authorization: `Bearer ${rawToken}` }),
      responseHeaders: new Headers(),
      address: "127.0.0.1",
      secret: "test-secret",
      setupCode: "",
    };
    await assert.rejects(
      () => execute(db, reg, cmd, body, state),
      (err) => err.status === 403 && err.code === "forbidden",
      `${cmd} must be forbidden for delegated token`,
    );
  }
});
