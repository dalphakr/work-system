import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  events,
  members,
  models,
  workspaces,
} from "@work-system/db/schema/account";
import {
  builtinRdbMembers,
  builtinRdbSettings,
} from "@work-system/db/schema/builtin-rdb";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import {
  issueGenerationJobs,
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { delegatedActionGroup } from "@work-system/protocol/agent-runs";
import { eq } from "drizzle-orm";
import { makeRegistry } from "../src/commands.ts";
import { context } from "../src/context.ts";
import { canUseIssueSources } from "../src/modules/projects/generation.ts";
import { listenToCommands } from "./command-http.fixture.mjs";
import { signup } from "./directory-session.fixture.mjs";

test("DC-11 shares and designates once, using only text readable by the destination audience", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "dc11-"));
  const host = await openDatabase(dir, undefined, { release: "a".repeat(40) });
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { db } = host;
  const rdb = randomUUID(),
    secret = randomBytes(32).toString("hex"),
    projectId = randomUUID(),
    channelId = randomUUID();
  await db.insert(workspaces).values({ id: rdb, name: "Workspace" });
  const a = await signup(host, "Sender", rdb, secret),
    b = await signup(host, "Reader", rdb, secret);
  await db.update(members).set({ role: "owner" }).where(eq(members.id, a.id));
  await db.update(members).set({ role: "member" }).where(eq(members.id, b.id));
  await db.insert(builtinRdbSettings).values({
    workspaceId: rdb,
    displayName: "Restricted records",
    private: true,
  });
  await db.insert(projects).values({
    id: projectId,
    workspaceId: rdb,
    name: "Flow",
    identifier: "FLOW",
    repository: "example/fixture",
    repositoryId: "fixture",
    visibility: "public",
    defaultBranch: "main",
  });
  await db
    .insert(projectMembers)
    .values({ projectId, userId: a.id, role: "owner" });
  await db
    .insert(repositoryGrants)
    .values({ projectId, memberId: a.id, login: "sender", state: "granted" });
  await db.insert(channels).values({
    id: channelId,
    workspaceId: rdb,
    projectId,
    type: "project",
    name: "flow",
    creatorId: a.id,
  });
  await db.insert(channelMembers).values({ channelId, userId: a.id });
  const { invoke } = await listenToCommands(
    t,
    db,
    makeRegistry(host.userSql.available),
    secret,
  );
  await db.insert(models).values({
    workspaceId: rdb,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Test",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const origin = await invoke(a, "dataChannel.ensure", { rdb });
  const source = await invoke(a, "thread.create", {
    channelId: origin.channelId,
    body: "Hidden quarterly margin",
  });
  const reply = await invoke(a, "thread.create", {
    parentThreadId: source.id,
    body: "Confidential appendix",
  });
  const targets = async (who = a, id = source.id) =>
    (await invoke(who, "thread.shareTargets", { threadId: id })).channels;
  const flag = (rows, id = channelId) =>
    rows.find((c) => c.id === id)?.has_viewers_without_access;
  const measured = async () => {
    const options = db.$client.options,
      old = options.debug;
    let audienceQueries = 0;
    options.debug = (_connection, query) => {
      if (
        query.includes("builtin_rdb_settings") &&
        query.includes("project_members") &&
        query.includes("builtin_rdb_members")
      )
        audienceQueries++;
    };
    try {
      const rows = await targets();
      assert.equal(audienceQueries, 1);
      return rows;
    } finally {
      options.debug = old;
    }
  };
  // B can read the public project without joining its channel or project.
  assert.equal(flag(await measured()), true);
  const privateProject = randomUUID(),
    privateChannel = randomUUID();
  await db
    .insert(projects)
    .values({
      id: privateProject,
      workspaceId: rdb,
      name: "Staff",
      identifier: "STAFF",
      repository: "example/staff",
      repositoryId: "staff",
      visibility: "private",
      defaultBranch: "main",
    });
  await db
    .insert(projectMembers)
    .values({ projectId: privateProject, userId: a.id, role: "owner" });
  await db
    .insert(repositoryGrants)
    .values({
      projectId: privateProject,
      memberId: a.id,
      login: "sender",
      state: "granted",
    });
  await db
    .insert(channels)
    .values({
      id: privateChannel,
      workspaceId: rdb,
      projectId: privateProject,
      type: "project",
      name: "Staff",
      creatorId: a.id,
    });
  await db
    .insert(channelMembers)
    .values({ channelId: privateChannel, userId: a.id });
  const scopes = await measured();
  assert.equal(flag(scopes, privateChannel), false);
  assert.equal(flag(scopes), true);
  assert(scopes.some((c) => c.type === "self"));
  assert(
    scopes
      .filter((c) => c.type !== "project")
      .every((c) => !("has_viewers_without_access" in c)),
  );
  await db
    .update(channels)
    .set({ archived: true })
    .where(eq(channels.id, privateChannel));
  assert(!(await targets()).some((c) => c.id === privateChannel));
  await db.update(members).set({ active: false }).where(eq(members.id, b.id));
  assert.equal(flag(await targets()), false);
  await db.update(members).set({ active: true }).where(eq(members.id, b.id));
  await db
    .update(builtinRdbSettings)
    .set({ private: false })
    .where(eq(builtinRdbSettings.workspaceId, rdb));
  assert.equal(flag(await targets()), false);
  await db
    .update(builtinRdbSettings)
    .set({ private: true })
    .where(eq(builtinRdbSettings.workspaceId, rdb));
  assert.equal(flag(await targets()), true);
  const shareId = randomUUID();
  const i = { channelId, threadId: source.id, shareId, issue: {} };
  const counter = async () =>
    (await db.select().from(projects).where(eq(projects.id, projectId)))[0]
      .lastIssueNumber;
  const post = async (who, id) =>
    (await invoke(who, "thread.get", { threadId: id })).thread;
  const job = async (id) =>
    (
      await db
        .select()
        .from(issueGenerationJobs)
        .where(eq(issueGenerationJobs.threadId, id))
    )[0];
  // Failure during designation must roll back the already inserted share, its events and counter.
  await assert.rejects(
    invoke(a, "thread.share", { ...i, issue: { assigneeId: b.id } }),
    { code: "invalid_assignee" },
  );
  assert.equal(await counter(), 0);
  assert.equal((await post(a, source.id)).shareCount, 0);
  await assert.rejects(post(a, shareId), { status: 404 });
  const eventCount = () => db.$count(events, eq(events.workspaceId, rdb));
  const beforeSend = await eventCount();
  const [first, second] = await Promise.all([
    invoke(a, "thread.share", i),
    invoke(a, "thread.share", i),
  ]);
  assert.deepEqual(first, second);
  assert.equal(first.issue.identifier, "FLOW-001");
  assert.equal(first.issue.assigneeId, a.id);
  assert.equal(first.issue.threadId, shareId);
  assert.equal(first.source.id, source.id);
  assert.equal(first.issue.title, "Untitled issue");
  assert.equal(first.issue.titlePending, false);
  assert.equal(await job(shareId), undefined);
  const afterSend = await eventCount();
  assert(afterSend > beforeSend);
  assert.deepEqual(await invoke(a, "thread.share", i), first);
  assert.equal(await eventCount(), afterSend);
  const published = await db
    .select()
    .from(events)
    .where(eq(events.workspaceId, rdb));
  for (const [type, id] of [
    ["thread.created", shareId],
    ["projects.issue.updated", shareId],
    ["thread.updated", source.id],
  ]) {
    assert.equal(
      published.filter((e) => e.type === type && e.payload.threadId === id)
        .length,
      1,
    );
  }
  assert.equal(await counter(), 1);
  assert.equal((await post(a, source.id)).shareCount, 1);
  assert.equal(
    (await invoke(a, "thread.listShares", { threadId: source.id })).length,
    1,
  );
  await assert.rejects(post(b, source.id), { status: 404 });
  const masked = await post(b, shareId);
  assert.equal(masked.isIssue, true);
  assert.equal(masked.source, null);
  const visibleIssue = await invoke(b, "projects.issue.get", {
    threadId: shareId,
  });
  assert.equal(visibleIssue.title, "Untitled issue");
  assert(!JSON.stringify([masked, visibleIssue]).includes(source.body));
  const note = await invoke(a, "thread.share", {
    ...i,
    shareId: randomUUID(),
    body: "Investigate totals",
    issue: { priority: "high" },
  });
  assert.equal(note.issue.identifier, "FLOW-002");
  assert.equal(note.issue.title, "Investigate totals");
  const noteJob = await job(note.id);
  assert.deepEqual(noteJob.sourceThreadIds, [note.id]);
  assert(!noteJob.fields.includes("priority"));
  assert(!noteJob.prompt.includes(source.body));
  assert(!noteJob.prompt.includes(reply.body));
  assert.match(noteJob.prompt, /Investigate totals/);
  const privatePost = await invoke(a, "thread.create", {
    channelId: origin.channelId,
    visibility: "private",
    body: "Draft",
  });
  assert.deepEqual(await targets(a, privatePost.id), []);
  await assert.rejects(targets(b), { status: 404 });
  const ordinaryTarget = (await targets(a, shareId)).find((c) => c.id === channelId);
  assert(ordinaryTarget);
  assert(!("has_viewers_without_access" in ordinaryTarget));
  await assert.rejects(
    invoke(a, "thread.share", {
      ...i,
      shareId: randomUUID(),
      threadId: privatePost.id,
    }),
    { code: "forbidden" },
  );
  await assert.rejects(
    invoke(a, "thread.share", {
      ...i,
      shareId: randomUUID(),
      threadId: shareId,
    }),
    { code: "invalid_input" },
  );
  await assert.rejects(
    invoke(a, "thread.share", {
      ...i,
      shareId: randomUUID(),
      channelId: origin.channelId,
    }),
    { code: "invalid_input" },
  );
  await assert.rejects(
    invoke(b, "thread.share", { ...i, shareId: randomUUID() }),
    { status: 404 },
  );
  await db.insert(builtinRdbMembers).values({ memberId: b.id });
  await assert.rejects(
    invoke(b, "thread.share", { ...i, shareId: randomUUID() }),
    { code: "forbidden" },
  );
  assert.equal(flag(await targets()), false);
  assert(!(await targets(b)).some((c) => c.id === channelId));
  const shared = await invoke(a, "thread.share", {
    ...i,
    shareId: randomUUID(),
    body: "Discuss",
  });
  const sharedJob = await job(shared.id);
  assert(
    sharedJob.prompt.includes(source.body) &&
      sharedJob.prompt.includes(reply.body),
  );
  const [stored] = await db
    .select()
    .from(threads)
    .where(eq(threads.id, shared.id));
  const allowed = () =>
    db.transaction((tx) =>
      canUseIssueSources(
        context(tx, { memberId: a.id, workspaceId: rdb, role: "owner" }),
        stored,
        sharedJob,
      ),
    );
  assert.equal(await allowed(), true);
  await db
    .delete(builtinRdbMembers)
    .where(eq(builtinRdbMembers.memberId, b.id));
  assert.equal(await allowed(), false);
  assert.equal(flag(await targets()), true);
  await assert.rejects(targets(b), { status: 404 });
  await invoke(a, "projects.issue.remove", { threadId: note.id });
  assert.equal((await post(a, note.id)).canCreateIssue, true);
  const attached = await invoke(a, "projects.issue.createFromThread", {
    threadId: note.id,
    title: "Manual title",
  });
  assert.equal(attached.titleSource, "manual");
  assert.equal(attached.identifier, "FLOW-004");
  assert.equal((await post(b, note.id)).source, null);
  const ordinary = await invoke(a, "thread.share", {
    threadId: shareId,
    channelId,
    body: "Ordinary",
    shareId: randomUUID(),
  });
  assert.equal(ordinary.canCreateIssue, false);
  await assert.rejects(
    invoke(a, "projects.issue.createFromThread", { threadId: ordinary.id }),
    { code: "thread_not_eligible" },
  );
  const fileShare = await invoke(a, "thread.share", {
    threadId: source.id,
    shareId: randomUUID(),
    file: { projectId, path: "notes.md" },
  });
  assert.equal(fileShare.canCreateIssue, false);
  await assert.rejects(
    invoke(a, "projects.issue.createFromThread", { threadId: fileShare.id }),
    { code: "thread_not_eligible" },
  );
  assert.equal(delegatedActionGroup("thread.share", i), "issues_prs");
  assert.equal(delegatedActionGroup("thread.share", { channelId }), "posts");
});
