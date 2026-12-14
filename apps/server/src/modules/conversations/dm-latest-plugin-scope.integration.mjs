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
  session,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import { pluginReleases, plugins } from "@work-system/db/schema/plugins";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { prepare } from "@work-system/plugin-runtime";
import { and, eq, gt } from "drizzle-orm";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";
import { requests } from "../account/request.ts";

test("plugin-scoped dm.list latestPost and dm.updated enforce PB-07 and channel access (05 DM-23~DM-26, 07 PB-07)", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-dm-latest-plugin-"));
  const previousDataDir = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = directory;
  const { db, close } = await openDatabase(directory);
  t.after(async () => {
    await close();
    await rm(directory, { recursive: true, force: true });
    if (previousDataDir === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = previousDataDir;
  });

  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "DM latest plugin scope" })
    .returning();
  const registry = makeRegistry();

  function makeRequestState(sessionId) {
    return {
      origin: "http://127.0.0.1:1",
      headers: new Headers(),
      responseHeaders: new Headers(),
      address: "127.0.0.1",
      secret: "dm-latest-plugin-scope-secret",
      setupCode: "",
      sessionId,
    };
  }

  async function member(name, role = "member") {
    const id = randomUUID();
    const sessionId = randomUUID();
    await db.insert(user).values({
      id,
      name,
      email: `${name.replace(/\s+/g, ".").toLowerCase()}@example.test`,
    });
    await db.insert(members).values({ id, workspaceId: workspace.id, role });
    await db.insert(session).values({
      id: sessionId,
      userId: id,
      token: randomUUID(),
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const run = (command, input = {}) =>
      requests.run(makeRequestState(sessionId), () =>
        db.transaction((tx) => {
          const entry = registry.commands.get(command);
          return entry.run(
            entry.definition.input.parse(input),
            context(tx, { workspaceId: workspace.id, memberId: id, role }),
          );
        }),
      );
    return {
      id,
      sessionId,
      run,
      openView: (input) =>
        run("plugin.open", { pluginId: plugin.id, ...input }),
      host: (viewId, name, input = {}) =>
        run("plugin.hostCommand", { viewId, name, input }),
    };
  }

  const jinsu = await member("Jinsu Choi", "owner");
  const anna = await member("Anna");
  const james = await member("James");

  // Install a static screen-only plugin with global and thread entrypoints so
  // plugin.open issues real signed view tokens without spawning an MCP server.
  const bundle = prepare([
    {
      path: "plugin.json",
      bytes: Buffer.from(
        JSON.stringify({
          name: "scope-check",
          version: "1.0.0",
          description: "PB-07 DM latestPost test fixture",
          extensions: {
            "work-system": {
              screens: [
                { type: "global", resource: "ui/screen.html" },
                { type: "thread", resource: "ui/screen.html" },
              ],
            },
          },
        }),
      ),
    },
    {
      path: "ui/screen.html",
      bytes: Buffer.from("<!doctype html><html><body>Scope</body></html>"),
    },
  ]);
  const pluginId = randomUUID();
  const releaseId = randomUUID();
  const [plugin] = await db
    .insert(plugins)
    .values({
      id: pluginId,
      workspaceId: workspace.id,
      name: bundle.metadata.name,
      path: "scope-check",
      addedBy: jinsu.id,
      sourceType: "package",
      activeReleaseId: releaseId,
      latestReleaseId: releaseId,
      enabled: true,
      executionLocation: "server",
      encryptedEnv: "",
    })
    .returning();
  await db.insert(pluginReleases).values({
    id: releaseId,
    pluginId,
    wasActive: true,
    commitSha: "1".repeat(40),
    treeSha: "2".repeat(40),
    createdBy: jinsu.id,
    files: Object.fromEntries(
      [...bundle.content.entries()].map(([path, bytes]) => [
        path,
        bytes.toString("base64"),
      ]),
    ),
    catalog: {
      metadata: bundle.metadata,
      tools: [],
      skills: bundle.skills,
    },
  });

  const sequence = async () =>
    (
      await db
        .select({ sequence: workspaces.sequence })
        .from(workspaces)
        .where(eq(workspaces.id, workspace.id))
    )[0].sequence;

  const eventsSince = async (after, type) =>
    (
      await db
        .select({ payload: events.payload, audience: events.audience })
        .from(events)
        .where(
          and(
            eq(events.workspaceId, workspace.id),
            gt(events.sequence, after),
            eq(events.type, type),
          ),
        )
        .orderBy(events.sequence)
    ).map((e) => ({
      audienceType: e.audience.type,
      to: e.audience.id,
      channelId: e.payload.channelId,
      id: e.payload.latestPost?.id ?? null,
      preview: e.payload.latestPost?.preview ?? null,
    }));

  const dmUpdates = (after) => eventsSince(after, "dm.updated");
  const dmOpens = (after) => eventsSince(after, "dm.opened");

  // Prepare channels across different scopes:
  // 1) Public workspace channel with a public post (in PB-07 scope)
  const publicCh = await jinsu.run("channel.create", { name: "Public room" });
  const pubPost = await jinsu.run("thread.create", {
    channelId: publicCh.id,
    body: "Public note",
  });
  const myPrivateInPublic = await jinsu.run("thread.create", {
    channelId: publicCh.id,
    body: "My private draft in public channel",
    visibility: "private",
  });

  // 2) Empty public workspace channel (no post in scope -> link hidden by #1362 assumption)
  const emptyCh = await jinsu.run("channel.create", { name: "Empty room" });

  // 3) Public workspace channel whose only post is Private (no post in PB-07 scope -> link hidden)
  const privateOnlyCh = await jinsu.run("channel.create", {
    name: "Private only room",
  });
  await jinsu.run("thread.create", {
    channelId: privateOnlyCh.id,
    body: "Only a private draft",
    visibility: "private",
  });

  // 4) Private project channel accessible only to Jinsu (not Anna or James)
  const privProjId = randomUUID();
  await db.insert(projects).values({
    id: privProjId,
    workspaceId: workspace.id,
    name: "Secret project",
    identifier: "SEC",
    repositoryId: "repo-sec",
    repository: "fixture/sec",
    defaultBranch: "main",
    visibility: "private",
  });
  await db.insert(projectMembers).values({
    projectId: privProjId,
    userId: jinsu.id,
    role: "admin",
  });
  await db.insert(repositoryGrants).values({
    projectId: privProjId,
    memberId: jinsu.id,
    login: "jinsu",
    state: "granted",
  });
  const privProjCh = await jinsu.run("channel.create", {
    name: "Secret project channel",
    projectId: privProjId,
  });
  const privProjPost = await jinsu.run("thread.create", {
    channelId: privProjCh.id,
    body: "Secret roadmap",
  });

  // 5) Direct conversations: self chat, pair (Jinsu+Anna), secret (Jinsu+James)
  const self = await jinsu.run("dm.open", { memberId: jinsu.id });
  const selfRoot = await jinsu.run("thread.create", {
    channelId: self.id,
    body: "First self note",
  });
  await jinsu.run("thread.create", {
    channelId: self.id,
    body: "Newer self note outside scope",
  });

  const secret = await jinsu.run("dm.open", { memberId: james.id });
  const secretPost = await jinsu.run("thread.create", {
    channelId: secret.id,
    body: "Between Jinsu and James",
  });

  const pair = await jinsu.run("dm.open", { memberId: anna.id });
  const rootInPair = await jinsu.run("thread.create", {
    channelId: pair.id,
    body: "Scoped pair root",
  });
  const replyInPair = await anna.run("thread.create", {
    parentThreadId: rootInPair.id,
    body: "Scoped pair reply",
  });
  const newerOutside = await jinsu.run("thread.create", {
    channelId: pair.id,
    body: "Newer sibling outside bound thread",
  });

  // --- 1. Unbound views see no DMs; dm.open is forbidden; dm.list emits no events ---
  const globalView = await jinsu.openView({ entrypoint: "global" });
  const publicThreadView = await jinsu.openView({
    entrypoint: "thread",
    threadId: pubPost.id,
  });
  const rootView = await jinsu.openView({
    entrypoint: "thread",
    threadId: rootInPair.id,
  });
  const selfView = await jinsu.openView({
    entrypoint: "thread",
    threadId: selfRoot.id,
  });

  let mark = await sequence();
  assert.deepEqual(await jinsu.host(globalView.viewId, "dm.list"), []);
  assert.deepEqual(await jinsu.host(publicThreadView.viewId, "dm.list"), []);
  for (const dmOpenInput of [
    { channelId: pair.id },
    { memberId: anna.id },
    { memberId: james.id },
  ]) {
    await assert.rejects(
      jinsu.host(rootView.viewId, "dm.open", dmOpenInput),
      (e) => e.code === "forbidden" && e.status === 403,
    );
  }
  // Another member cannot use Jinsu's plugin view token.
  await assert.rejects(
    anna.host(rootView.viewId, "dm.list"),
    (e) => e.code === "forbidden" && e.status === 403,
  );
  assert.deepEqual(await dmOpens(mark), []);
  assert.deepEqual(await dmUpdates(mark), []);

  // --- 2. In-scope DM shows only the bound thread subtree as latestPost (05 DM-26, 10.6) ---
  assert.equal(
    (await jinsu.run("dm.list")).find((c) => c.id === pair.id).latestPost.id,
    newerOutside.id,
  );
  mark = await sequence();
  const scopedPairList = await jinsu.host(rootView.viewId, "dm.list");
  assert.deepEqual(
    scopedPairList.map((c) => c.id),
    [pair.id],
  );
  assert.equal(scopedPairList[0].latestPost.id, replyInPair.id);
  assert.equal(scopedPairList[0].latestPost.mine, false);
  assert.equal(scopedPairList[0].latestPost.authorId, anna.id);
  assert.equal(scopedPairList[0].latestPost.preview, "Scoped pair reply");
  assert.deepEqual(await dmUpdates(mark), []);

  // Self chat plugin view sees only self chat and its bound subtree.
  const scopedSelfList = await jinsu.host(selfView.viewId, "dm.list");
  assert.deepEqual(
    scopedSelfList.map((c) => c.id),
    [self.id],
  );
  assert.equal(scopedSelfList[0].latestPost.id, selfRoot.id);
  assert.equal(scopedSelfList[0].latestPost.mine, true);
  assert.equal(scopedSelfList[0].latestPost.preview, "First self note");

  // Private reply inside bound subtree does not become latestPost and emits no dm.updated.
  mark = await sequence();
  const privateReply = await jinsu.run("thread.create", {
    parentThreadId: rootInPair.id,
    body: "Private note under bound root",
    visibility: "private",
  });
  assert.deepEqual(await dmUpdates(mark), []);
  assert.equal(
    (await jinsu.host(rootView.viewId, "dm.list"))[0].latestPost.id,
    replyInPair.id,
  );

  // Deleting replyInPair falls back to rootInPair, never to newerOutside.
  await anna.run("thread.delete", { threadId: replyInPair.id });
  assert.equal(
    (await jinsu.host(rootView.viewId, "dm.list"))[0].latestPost.id,
    rootInPair.id,
  );

  // A view bound to a Private thread in pair sees latestPost: null until published.
  const privView = await jinsu.openView({
    entrypoint: "thread",
    threadId: privateReply.id,
  });
  const beforePublish = await jinsu.host(privView.viewId, "dm.list");
  assert.deepEqual(
    beforePublish.map((c) => c.id),
    [pair.id],
  );
  assert.equal(beforePublish[0].latestPost, null);
  mark = await sequence();
  await jinsu.run("thread.publish", { threadId: privateReply.id });
  const publishUpdates = await dmUpdates(mark);
  assert.deepEqual(
    publishUpdates.map((u) => [u.audienceType, u.to, u.channelId, u.id]).sort(),
    [
      ["member", anna.id, pair.id, privateReply.id],
      ["member", jinsu.id, pair.id, privateReply.id],
    ].sort(),
  );
  assert.equal(
    (await jinsu.host(privView.viewId, "dm.list"))[0].latestPost.id,
    privateReply.id,
  );

  // --- 3. Conversation links in latestPost.preview follow PB-07 and #1362 channel assumption ---
  mark = await sequence();
  const linkedReply = await jinsu.run("thread.create", {
    parentThreadId: rootInPair.id,
    body: [
      `[secret thread](thread://${secretPost.id})`,
      `[secret dm](/#/channel/${secret.id})`,
      `[sibling post](thread://${newerOutside.id})`,
      `[my private draft](thread://${myPrivateInPublic.id})`,
      `[empty room](/#/channel/${emptyCh.id})`,
      `[private only room](/#/channel/${privateOnlyCh.id})`,
      `[public room](/#/channel/${publicCh.id})`,
      `[public note](thread://${pubPost.id})`,
      `[bound root](thread://${rootInPair.id})`,
      `[this dm](/#/channel/${pair.id})`,
    ].join(" | "),
  });
  // Normal Jinsu sees every link label they have access to.
  const expectedNormalJinsu = [
    "secret thread",
    "secret dm",
    "sibling post",
    "my private draft",
    "empty room",
    "private only room",
    "public room",
    "public note",
    "bound root",
    "this dm",
  ].join(" | ");
  // Normal Anna cannot see secret DM or Jinsu's private draft, but can see public channels and pair DM.
  const expectedNormalAnna = [
    "Private conversation",
    "Private conversation",
    "sibling post",
    "Private conversation",
    "empty room",
    "private only room",
    "public room",
    "public note",
    "bound root",
    "this dm",
  ].join(" | ");
  // Plugin-scoped Jinsu hides out-of-scope DM, sibling thread, Private thread,
  // empty channel, and private-only channel; keeps in-scope public channel/post and bound DM/thread.
  const expectedScopedJinsu = [
    "Private conversation",
    "Private conversation",
    "Private conversation",
    "Private conversation",
    "Private conversation",
    "Private conversation",
    "public room",
    "public note",
    "bound root",
    "this dm",
  ].join(" | ");

  assert.equal(
    (await jinsu.run("dm.list")).find((c) => c.id === pair.id).latestPost
      .preview,
    expectedNormalJinsu,
  );
  assert.equal(
    (await anna.run("dm.list")).find((c) => c.id === pair.id).latestPost
      .preview,
    expectedNormalAnna,
  );
  const scopedLinks = (await jinsu.host(rootView.viewId, "dm.list"))[0]
    .latestPost;
  assert.equal(scopedLinks.id, linkedReply.id);
  assert.equal(scopedLinks.preview, expectedScopedJinsu);

  // dm.updated carries each participant's own scoped preview and never reaches James.
  const linkUpdates = await dmUpdates(mark);
  assert.deepEqual(
    linkUpdates.map((u) => [u.audienceType, u.to, u.channelId]).sort(),
    [
      ["member", anna.id, pair.id],
      ["member", jinsu.id, pair.id],
    ].sort(),
  );
  assert.equal(
    linkUpdates.find((u) => u.to === jinsu.id).preview,
    expectedNormalJinsu,
  );
  assert.equal(
    linkUpdates.find((u) => u.to === anna.id).preview,
    expectedNormalAnna,
  );

  // 3b. Full-URL and worksystem:// links to out-of-scope channels/threads are also hidden.
  const fullUrlReply = await jinsu.run("thread.create", {
    parentThreadId: rootInPair.id,
    body: [
      `[full secret dm](https://example.test/#/channel/${secret.id})`,
      `[full secret post](https://example.test/threads/${secretPost.id})`,
      `[wrapped empty](worksystem://open?url=${encodeURIComponent(`https://example.test/#/channel/${emptyCh.id}`)})`,
      `[wrapped pub](worksystem://open?url=${encodeURIComponent(`https://example.test/#/channel/${publicCh.id}`)})`,
    ].join(" | "),
  });
  assert.equal(
    (await jinsu.host(rootView.viewId, "dm.list"))[0].latestPost.id,
    fullUrlReply.id,
  );
  assert.equal(
    (await jinsu.host(rootView.viewId, "dm.list"))[0].latestPost.preview,
    "Private conversation | Private conversation | Private conversation | wrapped pub",
  );

  // Private project channel links: Anna's dm.updated and plugin view both hide it.
  mark = await sequence();
  const projectLinkReply = await jinsu.run("thread.create", {
    parentThreadId: rootInPair.id,
    body: `Read [secret project](/#/channel/${privProjCh.id}) and [roadmap](thread://${privProjPost.id})`,
  });
  const annaRootView = await anna.openView({
    entrypoint: "thread",
    threadId: rootInPair.id,
  });
  assert.equal(
    (await anna.host(annaRootView.viewId, "dm.list"))[0].latestPost.preview,
    "Read Private conversation and Private conversation",
  );
  assert.equal(
    (await jinsu.host(rootView.viewId, "dm.list"))[0].latestPost.preview,
    "Read secret project and roadmap",
  );
  const projLinkUpdates = await dmUpdates(mark);
  assert.equal(
    projLinkUpdates.find((u) => u.to === anna.id).preview,
    "Read Private conversation and Private conversation",
  );
  assert.equal(
    projLinkUpdates.find((u) => u.to === jinsu.id).preview,
    "Read secret project and roadmap",
  );
  assert.ok(!projLinkUpdates.some((u) => u.to === james.id));
  assert.equal(
    (await jinsu.host(rootView.viewId, "dm.list"))[0].latestPost.id,
    projectLinkReply.id,
  );

  // --- 4. Share cards without added words respect PB-07 and channel access ---
  // 4a. Share of out-of-scope DM post into pair DM:
  mark = await sequence();
  const secretCard = await jinsu.run("thread.share", {
    threadId: secretPost.id,
    channelId: pair.id,
  });
  const secretCardView = await jinsu.openView({
    entrypoint: "thread",
    threadId: secretCard.id,
  });
  assert.equal(
    (await jinsu.run("dm.list")).find((c) => c.id === pair.id).latestPost
      .preview,
    "Between Jinsu and James",
  );
  assert.equal(
    (await jinsu.host(secretCardView.viewId, "dm.list"))[0].latestPost.preview,
    "Shared a thread",
  );
  const secretShareUpdates = await dmUpdates(mark);
  assert.deepEqual(
    secretShareUpdates.map((u) => [u.to, u.channelId, u.preview]).sort(),
    [
      [anna.id, pair.id, "Shared a thread"],
      [jinsu.id, pair.id, "Between Jinsu and James"],
    ].sort(),
  );

  // Editing secretPost sends dm.updated for pair only to Jinsu (and secret DM to Jinsu+James),
  // never to Anna; Jinsu's plugin view still hides the out-of-scope original.
  mark = await sequence();
  await jinsu.run("thread.update", {
    threadId: secretPost.id,
    body: "Between Jinsu and James updated",
  });
  const secretEditUpdates = await dmUpdates(mark);
  assert.ok(
    secretEditUpdates.some(
      (u) =>
        u.to === jinsu.id &&
        u.channelId === pair.id &&
        u.preview === "Between Jinsu and James updated",
    ),
  );
  assert.ok(!secretEditUpdates.some((u) => u.to === anna.id));
  assert.ok(
    !secretEditUpdates.some(
      (u) => u.to === james.id && u.channelId === pair.id,
    ),
  );
  assert.equal(
    (await jinsu.host(secretCardView.viewId, "dm.list"))[0].latestPost.preview,
    "Shared a thread",
  );

  // 4b. Share of a sibling thread in the SAME DM (outside the bound share card subtree):
  const siblingCard = await jinsu.run("thread.share", {
    threadId: newerOutside.id,
    channelId: pair.id,
  });
  const siblingCardView = await jinsu.openView({
    entrypoint: "thread",
    threadId: siblingCard.id,
  });
  assert.equal(
    (await jinsu.run("dm.list")).find((c) => c.id === pair.id).latestPost
      .preview,
    "Newer sibling outside bound thread",
  );
  assert.equal(
    (await jinsu.host(siblingCardView.viewId, "dm.list"))[0].latestPost.preview,
    "Shared a thread",
  );

  // 4c. Share of a share whose intermediate hop lives in an out-of-scope DM:
  // public post -> shared into secret DM -> shared into pair DM.
  const hopInSecret = await jinsu.run("thread.share", {
    threadId: pubPost.id,
    channelId: secret.id,
  });
  const chainedCard = await jinsu.run("thread.share", {
    threadId: hopInSecret.id,
    channelId: pair.id,
  });
  const chainedCardView = await jinsu.openView({
    entrypoint: "thread",
    threadId: chainedCard.id,
  });
  // Normal Jinsu follows the chain to pubPost, but the plugin view stops at the
  // out-of-scope intermediate hop in secret DM.
  assert.equal(
    (await jinsu.run("dm.list")).find((c) => c.id === pair.id).latestPost
      .preview,
    "Public note",
  );
  assert.equal(
    (await jinsu.host(chainedCardView.viewId, "dm.list"))[0].latestPost.preview,
    "Shared a thread",
  );

  // 4d. Share of an in-scope public post still applies PB-07 to links inside the original:
  const pubWithLinks = await jinsu.run("thread.create", {
    channelId: publicCh.id,
    body: `From public: [secret](thread://${secretPost.id}), [secret dm](/#/channel/${secret.id}), [empty](/#/channel/${emptyCh.id}), [pub](/#/channel/${publicCh.id})`,
  });
  const pubCard = await jinsu.run("thread.share", {
    threadId: pubWithLinks.id,
    channelId: pair.id,
  });
  const pubCardView = await jinsu.openView({
    entrypoint: "thread",
    threadId: pubCard.id,
  });
  assert.equal(
    (await jinsu.host(pubCardView.viewId, "dm.list"))[0].latestPost.preview,
    "From public: Private conversation, Private conversation, Private conversation, pub",
  );

  // 4e. Share of a private project post into pair DM:
  // Anna gets `Shared a thread` in dm.updated & plugin view; Jinsu loses preview when removed.
  mark = await sequence();
  const privProjCard = await jinsu.run("thread.share", {
    threadId: privProjPost.id,
    channelId: pair.id,
  });
  const privProjShareUpdates = await dmUpdates(mark);
  assert.deepEqual(
    privProjShareUpdates.map((u) => [u.to, u.channelId, u.preview]).sort(),
    [
      [anna.id, pair.id, "Shared a thread"],
      [jinsu.id, pair.id, "Secret roadmap"],
    ].sort(),
  );
  const jinsuProjCardView = await jinsu.openView({
    entrypoint: "thread",
    threadId: privProjCard.id,
  });
  const annaProjCardView = await anna.openView({
    entrypoint: "thread",
    threadId: privProjCard.id,
  });
  assert.equal(
    (await jinsu.host(jinsuProjCardView.viewId, "dm.list"))[0].latestPost
      .preview,
    "Secret roadmap",
  );
  assert.equal(
    (await anna.host(annaProjCardView.viewId, "dm.list"))[0].latestPost.preview,
    "Shared a thread",
  );

  // Editing the private project original notifies only Jinsu, never Anna or James.
  mark = await sequence();
  await jinsu.run("thread.update", {
    threadId: privProjPost.id,
    body: "Secret roadmap v2",
  });
  const privProjEditUpdates = await dmUpdates(mark);
  assert.deepEqual(
    privProjEditUpdates.map((u) => [u.to, u.channelId, u.preview]),
    [[jinsu.id, pair.id, "Secret roadmap v2"]],
  );
  assert.equal(
    (await jinsu.host(jinsuProjCardView.viewId, "dm.list"))[0].latestPost
      .preview,
    "Secret roadmap v2",
  );

  // After Jinsu loses access to the private project, the plugin view hides the original.
  await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, privProjId),
        eq(projectMembers.userId, jinsu.id),
      ),
    );
  assert.equal(
    (await jinsu.host(jinsuProjCardView.viewId, "dm.list"))[0].latestPost
      .preview,
    "Shared a thread",
  );

  // --- 5. Group DM history_visible_from, Dev view token, and leaving revocation ---
  const room = await jinsu.run("dm.createGroup", {
    memberIds: [anna.id, james.id],
  });
  const beforeJoin = await anna.run("thread.create", {
    channelId: room.id,
    body: "Before James rejoined",
  });
  await james.run("channel.leave", { channelId: room.id });
  await anna.run("channel.addMembers", {
    channelId: room.id,
    memberIds: [james.id],
    share_history: false,
  });
  await james.openView({ entrypoint: "thread", threadId: beforeJoin.id });
  const afterJoin = await anna.run("thread.create", {
    channelId: room.id,
    body: `Welcome back: [old](thread://${beforeJoin.id}) and [secret](thread://${secretPost.id}) and [pub](/#/channel/${publicCh.id})`,
  });
  // Exercise plugin.bindDevView as well as plugin.open.
  const jamesDevView = await james.run("plugin.bindDevView", {
    pluginId: "dev-scope-check",
    deviceId: randomUUID(),
    releaseId: randomUUID(),
    entrypoint: "thread",
    threadId: afterJoin.id,
    fileTypes: [],
  });
  const jamesRoomList = await james.host(jamesDevView.viewId, "dm.list");
  assert.deepEqual(
    jamesRoomList.map((c) => c.id),
    [room.id],
  );
  assert.equal(jamesRoomList[0].latestPost.id, afterJoin.id);
  assert.equal(
    jamesRoomList[0].latestPost.preview,
    "Welcome back: Private conversation and Private conversation and pub",
  );
  // memberIds filter also stays within PB-07 scope: an unbound view sees nothing,
  // while the bound group DM view sees only its bound group DM with scoped latestPost.
  assert.deepEqual(
    await jinsu.host(rootView.viewId, "dm.list", {
      memberIds: [anna.id, james.id],
    }),
    [],
  );
  const filteredGroup = await james.host(jamesDevView.viewId, "dm.list", {
    memberIds: [jinsu.id, anna.id],
  });
  assert.deepEqual(
    filteredGroup.map((c) => c.id),
    [room.id],
  );
  assert.equal(filteredGroup[0].latestPost.id, afterJoin.id);

  // Members see the original in dm.updated. The plugin bound to the share
  // still cannot read the original outside its own thread scope.
  mark = await sequence();
  const preHistoryCard = await anna.run("thread.share", {
    threadId: beforeJoin.id,
    channelId: room.id,
  });
  const preHistoryShareUpdates = await dmUpdates(mark);
  assert.equal(
    preHistoryShareUpdates.find((u) => u.to === james.id).preview,
    "Before James rejoined",
  );
  assert.equal(
    preHistoryShareUpdates.find((u) => u.to === anna.id).preview,
    "Before James rejoined",
  );
  const jamesPreHistoryCardView = await james.openView({
    entrypoint: "thread",
    threadId: preHistoryCard.id,
  });
  assert.equal(
    (await james.host(jamesPreHistoryCardView.viewId, "dm.list"))[0].latestPost
      .preview,
    "Shared a thread",
  );
  mark = await sequence();
  await anna.run("thread.update", {
    threadId: beforeJoin.id,
    body: "Before James rejoined edited",
  });
  const preHistoryEditUpdates = await dmUpdates(mark);
  assert.deepEqual(
    preHistoryEditUpdates.map((u) => [u.to, u.channelId, u.preview]).sort(),
    [
      [anna.id, room.id, "Before James rejoined edited"],
      [james.id, room.id, "Before James rejoined edited"],
      [jinsu.id, room.id, "Before James rejoined edited"],
    ].sort(),
  );

  // Closing the DM hides it from plugin dm.list until a new public post reopens it.
  await james.run("dm.close", { channelId: room.id });
  assert.deepEqual(await james.host(jamesDevView.viewId, "dm.list"), []);
  await anna.run("thread.create", {
    parentThreadId: afterJoin.id,
    body: "Reopened reply",
  });
  assert.equal(
    (await james.host(jamesDevView.viewId, "dm.list"))[0].latestPost.preview,
    "Reopened reply",
  );

  // Leaving the group DM revokes the plugin view and stops dm.updated for James.
  await james.run("channel.leave", { channelId: room.id });
  await assert.rejects(
    james.host(jamesDevView.viewId, "dm.list"),
    (e) => e.code === "not_found" && e.status === 404,
  );
  mark = await sequence();
  const afterLeave = await anna.run("thread.create", {
    channelId: room.id,
    body: "After James left",
  });
  const leaveUpdates = await dmUpdates(mark);
  assert.deepEqual(
    leaveUpdates.map((u) => [u.to, u.channelId, u.id]).sort(),
    [
      [anna.id, room.id, afterLeave.id],
      [jinsu.id, room.id, afterLeave.id],
    ].sort(),
  );
});
