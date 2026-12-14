import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  events,
  members,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import { channelMembers, threads } from "@work-system/db/schema/conversations";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { and, eq } from "drizzle-orm";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";
import { applyGitHubReplyChange, postGitHubReply } from "./github-replies.ts";

test("GitHub PR replies keep their attribution and reuse current project access", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-github-reply-"));
  const { db, close } = await openDatabase(directory);
  t.after(async () => {
    await close();
    await rm(directory, { force: true, recursive: true });
  });
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "GitHub import fixture" })
    .returning();
  async function member(name) {
    const actor = {
      memberId: randomUUID(),
      workspaceId: workspace.id,
      role: "member",
    };
    await db
      .insert(user)
      .values({ id: actor.memberId, name, email: `${name}@example.test` });
    await db.insert(members).values({
      id: actor.memberId,
      workspaceId: workspace.id,
      role: actor.role,
    });
    return actor;
  }
  const owner = await member("Owner");
  const linked = await member("Linked");
  const guest = await member("Guest");
  const projectId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId: workspace.id,
    name: "Restricted GitHub import",
    identifier: "REMOTE",
    repository: "fixture/import",
    repositoryId: "remote-fixture",
    defaultBranch: "main",
    visibility: "private",
  });
  const projectPeople = [owner, linked];
  await db.insert(projectMembers).values(
    projectPeople.map(({ memberId }) => ({
      projectId,
      userId: memberId,
      role: "member",
    })),
  );
  await db.insert(repositoryGrants).values(
    projectPeople.map(({ memberId }) => ({
      projectId,
      memberId,
      login: memberId,
      state: "granted",
    })),
  );
  const registry = makeRegistry();
  const run = (actor, name, input) =>
    db.transaction((tx) =>
      registry.commands.get(name).run(input, context(tx, actor)),
    );
  const room = await run(owner, "channel.create", {
    name: "Project",
    projectId,
  });
  const issue = await run(owner, "thread.create", {
    channelId: room.id,
    body: "Tracked issue",
  });
  const privateIssue = await run(owner, "thread.create", {
    channelId: room.id,
    body: "Private parent",
    visibility: "private",
  });
  const github = {
    id: "42",
    login: "external-bot[bot]",
    avatarUrl: "https://avatars.githubusercontent.com/u/42",
  };
  const remote = {
    id: randomUUID(),
    parentThreadId: issue.id,
    type: "pr",
    body: `GitHub text [@Guest](member://${guest.memberId})`,
    createdAt: "2026-11-27T00:00:00.000Z",
    author: { memberId: null, github },
  };
  const ingest = (input) =>
    db.transaction((tx) => postGitHubReply(context(tx, owner), input));
  const rolledBack = { ...remote, id: randomUUID() };
  await assert.rejects(
    db.transaction(async (tx) => {
      await postGitHubReply(context(tx, owner), rolledBack);
      throw Error("The project pull insert failed.");
    }),
    /The project pull insert failed/u,
  );
  await assert.rejects(run(owner, "thread.get", { threadId: rolledBack.id }), {
    status: 404,
  });
  assert.deepEqual(await ingest(remote), { id: remote.id, channelId: room.id });
  await ingest(remote);
  const linkedRemote = {
    ...remote,
    id: randomUUID(),
    author: {
      memberId: linked.memberId,
      github: { ...github, id: "43", login: "linked" },
    },
  };
  await ingest(linkedRemote);
  await assert.rejects(
    ingest({ ...remote, id: randomUUID(), parentThreadId: privateIssue.id }),
    { status: 404 },
  );

  const reply = await run(owner, "thread.get", { threadId: remote.id });
  assert.equal(reply.thread.authorId, null);
  assert.deepEqual(reply.thread.githubAuthor, github);
  assert.equal(
    Date.parse(reply.thread.publishedAt),
    Date.parse(remote.createdAt),
  );
  assert.equal(
    (await run(owner, "thread.get", { threadId: issue.id })).thread.authorId,
    owner.memberId,
  );
  const search = await run(owner, "search.threads", { query: "GitHub text" });
  const result = search.results.find(({ id }) => id === remote.id);
  assert.equal(result.authorId, null);
  assert.equal(result.authorName, github.login);
  assert.deepEqual(result.githubAuthor, github);
  assert.deepEqual(
    (await run(guest, "search.threads", { query: "GitHub text" })).results,
    [],
  );
  assert.equal(
    (await run(owner, "thread.get", { threadId: linkedRemote.id })).thread
      .authorId,
    linked.memberId,
  );
  await assert.rejects(run(guest, "thread.get", { threadId: remote.id }), {
    status: 404,
  });
  assert.equal(
    (await run(owner, "thread.get", { threadId: privateIssue.id })).thread
      .isPrivate,
    true,
  );
  assert.equal(
    (
      await db
        .select()
        .from(channelMembers)
        .where(eq(channelMembers.channelId, room.id))
    ).length,
    1,
  );

  const notes = await run(owner, "notification.list", {});
  assert(!notes.some((note) => note.thread.id === rolledBack.id));
  const notice = notes.find((note) => note.thread.id === remote.id);
  assert.equal(notice.actorId, null);
  assert.deepEqual(notice.actor.github, github);
  assert.equal(notice.actor.name, github.login);
  assert.equal(
    notes.find((note) => note.thread.id === linkedRemote.id).actorId,
    linked.memberId,
  );
  assert.deepEqual(await run(guest, "notification.list", {}), []);
  const creates = (
    await db
      .select()
      .from(events)
      .where(
        and(
          eq(events.workspaceId, workspace.id),
          eq(events.type, "thread.created"),
        ),
      )
  ).filter(({ payload }) => payload.threadId === remote.id);
  assert.equal(creates.length, 1);
  assert.deepEqual(creates[0].audience, { type: "thread", id: remote.id });
  await db.transaction(async (tx) => {
    const visible = registry.visibility.get("thread");
    assert.equal(await visible(tx, owner, remote.id), true);
    assert.equal(await visible(tx, guest, remote.id), false);
  });

  const comment = {
    ...remote,
    id: randomUUID(),
    parentThreadId: remote.id,
    type: "thread",
    body: "Original GitHub comment",
  };
  await ingest(comment);
  const update = {
    threadId: comment.id,
    parentThreadId: remote.id,
    author: { githubId: github.id, memberId: null },
    change: {
      kind: "edit",
      body: `Updated GitHub comment [@Linked](member://${linked.memberId})`,
      updatedAt: "2026-11-27T00:01:00.000Z",
    },
  };
  const apply = (input) =>
    db.transaction((tx) => applyGitHubReplyChange(context(tx, owner), input));
  await assert.rejects(apply({ ...update, parentThreadId: issue.id }), {
    status: 404,
  });
  await assert.rejects(
    apply({ ...update, author: { ...update.author, githubId: "another" } }),
    { status: 404 },
  );
  await db.transaction(async (tx) => {
    await tx
      .update(threads)
      .set({ isPrivate: true })
      .where(eq(threads.id, issue.id));
    await assert.rejects(applyGitHubReplyChange(context(tx, owner), update), {
      status: 404,
    });
    await tx
      .update(threads)
      .set({ isPrivate: false })
      .where(eq(threads.id, issue.id));
  });
  await assert.rejects(
    db.transaction(async (tx) => {
      await applyGitHubReplyChange(context(tx, owner), update);
      throw Error("The remote revision record failed.");
    }),
    /The remote revision record failed/u,
  );
  assert.equal(
    (await run(linked, "thread.get", { threadId: comment.id })).thread.body,
    comment.body,
  );
  const changes = await Promise.all([apply(update), apply(update)]);
  assert.equal(changes.filter(({ changed }) => changed).length, 1);
  const edited = (await run(linked, "thread.get", { threadId: comment.id }))
    .thread;
  assert.equal(edited.body, update.change.body);
  assert.equal(
    Date.parse(edited.editedAt),
    Date.parse(update.change.updatedAt),
  );
  assert.equal(Date.parse(edited.publishedAt), Date.parse(comment.createdAt));
  assert.deepEqual(await run(linked, "notification.list", {}), []);
  await assert.rejects(run(guest, "thread.get", { threadId: comment.id }), {
    status: 404,
  });

  await run(linked, "channel.join", { channelId: room.id });
  const localReply = await run(linked, "thread.create", {
    channelId: room.id,
    parentThreadId: comment.id,
    body: "Work System reply with an existing GitHub binding",
  });
  const attachmentId = randomUUID();
  await run(linked, "attachment.upload", {
    id: attachmentId,
    name: "fixture.txt",
    data: Buffer.from("file").toString("base64"),
    size: 4,
    offset: 0,
  });
  const localUpdate = {
    ...update,
    threadId: localReply.id,
    parentThreadId: comment.id,
    author: { githubId: "43", memberId: linked.memberId },
    change: {
      ...update.change,
      body: `[Unrelated upload](attachment://${attachmentId})`,
    },
  };
  await assert.rejects(
    apply({ ...localUpdate, author: { githubId: "43", memberId: null } }),
    { status: 404 },
  );
  await assert.rejects(
    apply({
      ...localUpdate,
      author: { githubId: "43", memberId: owner.memberId },
    }),
    { status: 404 },
  );
  assert.equal((await apply(localUpdate)).changed, true);
  await assert.rejects(run(owner, "attachment.get", { id: attachmentId }), {
    status: 404,
  });

  const remove = {
    ...update,
    change: { kind: "delete", deletedAt: "2026-11-27T00:02:00.000Z" },
  };
  await run(linked, "later.save", { threadId: comment.id });
  assert.equal((await apply(remove)).changed, true);
  assert.equal((await apply(remove)).changed, false);
  assert.equal((await apply(update)).changed, false);
  await ingest(comment);
  const placeholder = (
    await run(linked, "thread.get", { threadId: comment.id })
  ).thread;
  assert.equal(placeholder.body, "");
  assert.equal(
    Date.parse(placeholder.deletedAt),
    Date.parse(remove.change.deletedAt),
  );
  assert.deepEqual(await run(linked, "later.list", {}), []);
  assert.equal(
    (await apply({ ...localUpdate, change: remove.change })).changed,
    true,
  );
  await assert.rejects(run(linked, "thread.get", { threadId: comment.id }), {
    status: 404,
  });
  const commentEvents = (await db.select().from(events))
    .filter(({ payload }) => payload.threadId === comment.id)
    .sort((left, right) => left.sequence - right.sequence);
  assert.deepEqual(
    commentEvents.map(({ type, payload, audience }) => ({
      type,
      payload,
      audience,
    })),
    ["thread.created", "thread.updated", "thread.deleted"].map((type) => ({
      type,
      payload: { threadId: comment.id, channelId: room.id },
      audience: { type: "thread", id: comment.id },
    })),
  );

  await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, owner.memberId),
      ),
    );
  await assert.rejects(run(owner, "thread.get", { threadId: remote.id }), {
    status: 404,
  });
  assert.deepEqual(await run(owner, "notification.list", {}), []);
  assert.deepEqual(
    (await run(owner, "search.threads", { query: "GitHub text" })).results,
    [],
  );
  await db.transaction(async (tx) => {
    const visible = registry.visibility.get("channel");
    assert.equal(await visible(tx, owner, room.id), false);
  });
  assert.equal(
    (await db.select().from(threads).where(eq(threads.id, remote.id))).length,
    1,
  );
});
