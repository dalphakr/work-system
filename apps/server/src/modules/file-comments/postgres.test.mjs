import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { workspaces } from "@work-system/db/schema/account";
import { channels, threads } from "@work-system/db/schema/conversations";
import {
  githubApps,
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { Registry } from "../../registry.ts";
import { register as conversations } from "../conversations/index.ts";
import { register } from "./index.ts";
import { moveFileChannelsForRenames } from "./rename.ts";

test("first posts share a channel, preserve quotes and disclose only readable comments", async () => {
  const directory = await mkdtemp(join(tmpdir(), "file-comment-check-"));
  const { db, close } = await openDatabase(directory);
  try {
    const projectId = "fixture",
      workspaceId = randomUUID(),
      a = "author",
      b = "reader";
    await db.insert(workspaces).values({ id: workspaceId, name: "Fixture" });
    await db.insert(projects).values({
      id: projectId,
      workspaceId,
      name: "Fixture",
      identifier: "FC",
      repository: "fixture/files",
      repositoryId: "123",
      defaultBranch: "main",
      visibility: "private",
    });
    await db
      .insert(projectMembers)
      .values([a, b].map((userId) => ({ projectId, userId, role: "member" })));
    const registry = new Registry();
    register(registry);
    conversations(registry);
    const events = [];
    const call = (memberId, name, body) =>
      db.transaction((tx) =>
        registry.commands.get(name).run(body, {
          db: tx,
          actor: { workspaceId, memberId, role: "member" },
          emit: async (type, payload, audience) => {
            events.push({ type, payload, audience });
          },
        }),
      );
    const file = { projectId, path: "docs/note.md" },
      bad = { projectId, path: "docs/failed.md" };
    const get = (user, ref = file) => call(user, "fileChannel.get", ref);
    assert.equal((await get(a)).canPost, false);
    await db.insert(repositoryGrants).values(
      [a, b].map((memberId) => ({
        projectId,
        memberId,
        login: memberId,
        state: "granted",
      })),
    );
    assert.equal((await get(a)).canPost, true);
    assert.equal((await get(a)).channelId, null);
    await assert.rejects(get("other"), (e) => e.code === "not_found");
    const [x, y] = await Promise.all([
      call(a, "fileChannel.ensure", file),
      call(b, "fileChannel.ensure", file),
    ]);
    assert.equal(x.channelId, y.channelId);
    assert.equal((await db.select().from(channels)).length, 0);
    const { channelId: invalid } = await call(a, "fileChannel.ensure", bad);
    await assert.rejects(
      call(a, "thread.create", {
        channelId: invalid,
        file: bad,
        body: "Invalid projection",
        sendToChannel: true,
      }),
    );
    assert.equal((await db.select().from(channels)).length, 0);
    const privateFile = { projectId, path: "private.md" };
    const prv = await call(a, "fileChannel.ensure", privateFile);
    const anchor = { quote: "Release notes", prefix: "", suffix: ".", line: 1 };
    const privatePost = await call(a, "thread.create", {
      ...prv,
      file: privateFile,
      fileAnchor: anchor,
      body: "Private",
      visibility: "private",
    });
    assert.equal((await get(a, privateFile)).threadCount, 1);
    const shared = await get(a, {
      ...privateFile,
      excludePrivateThreads: true,
    });
    assert.equal(shared.threadCount, 0);
    assert.equal(shared.channelId, null);
    assert.deepEqual(shared.anchors, []);
    assert.equal((await get(b, privateFile)).channelId, null);
    await assert.rejects(
      call(b, "thread.get", { threadId: privatePost.id }),
      (e) => e.code === "not_found",
    );
    assert(
      !events.some(
        (e) =>
          e.type === "fileChannel.created" &&
          e.payload.channelId === prv.channelId,
      ),
    );
    const first = {
      ...x,
      id: randomUUID(),
      file,
      body: "First",
      fileAnchor: anchor,
    };
    const posts = await Promise.all([
      call(a, "thread.create", first),
      call(b, "thread.create", { ...y, file, body: "Second" }),
    ]);
    assert.equal(posts[0].channelId, posts[1].channelId);
    assert.equal((await call(a, "thread.create", first)).id, first.id);
    const info = await get(b);
    assert.equal(info.threadCount, 2);
    assert.deepEqual(
      info.anchors.map((a) => a.anchor),
      [anchor],
    );
    assert.equal(
      events.filter(
        (e) =>
          e.type === "fileChannel.created" &&
          e.payload.channelId === x.channelId,
      ).length,
      1,
    );
    await assert.rejects(
      call(a, "thread.create", {
        ...first,
        fileAnchor: { ...anchor, line: 3 },
      }),
      (e) => e.code === "conflict",
    );
    const moves = [];
    const move = (renames, rollback = false) =>
      db.transaction(async (tx) => {
        await moveFileChannelsForRenames(
          {
            db: tx,
            actor: { workspaceId, memberId: a, role: "member" },
            emit: async (type, payload, audience) =>
              moves.push({ type, payload, audience }),
          },
          { projectId, renames },
        );
        if (rollback) throw Error("Rollback fixture");
      });
    const destination = { projectId, path: "archive/private.md" };
    const renamed = [{ oldPath: privateFile.path, newPath: destination.path }];
    await assert.rejects(move(renamed, true), /Rollback fixture/);
    assert.equal((await get(a, privateFile)).channelId, prv.channelId);
    moves.length = 0;
    await move([{ oldPath: privateFile.path, newPath: file.path }]);
    assert.equal(moves.length, 0);
    await Promise.all([move(renamed), move(renamed)]);
    assert.deepEqual(moves, [
      {
        type: "fileChannel.pathChanged",
        payload: {
          projectId,
          channelId: prv.channelId,
          oldPath: privateFile.path,
          newPath: destination.path,
        },
        audience: { type: "channel", id: prv.channelId },
      },
    ]);
    for (const [memberId, allowed] of [
      [a, true],
      [b, false],
      ["other", false],
    ]) {
      const visible = await db.transaction((tx) =>
        registry.visibility.get("channel")(
          tx,
          { role: "member", memberId, workspaceId },
          prv.channelId,
        ),
      );
      assert.equal(visible, allowed);
    }
    assert.deepEqual((await get(a, destination)).anchors[0].anchor, anchor);
    assert.equal((await get(b, destination)).channelId, null);
    assert.equal((await get(a, privateFile)).channelId, null);
    const fresh = await call(b, "fileChannel.ensure", privateFile);
    assert.notEqual(fresh.channelId, prv.channelId);
    await assert.rejects(
      call(a, "thread.create", {
        ...prv,
        file: privateFile,
        body: "Stale address",
      }),
      (e) => e.code === "not_found",
    );
    await call(b, "thread.create", {
      ...fresh,
      file: privateFile,
      body: "Replacement",
    });
    assert.equal((await get(b, privateFile)).channelId, fresh.channelId);
    assert.equal((await get(a, destination)).threadCount, 1);
    const secondPrivate = await call(b, "thread.create", {
      ...prv,
      file: destination,
      visibility: "private",
      body: "Second draft",
    });
    const publish = (user, id) =>
      call(user, "thread.publish", { threadId: id, scope: "thread_only" });
    await call(a, "thread.update", {
      threadId: privatePost.id,
      body: "Revised before publishing",
    });
    await Promise.all([
      publish(a, privatePost.id),
      publish(b, secondPrivate.id),
    ]);
    await publish(a, privatePost.id);
    assert.deepEqual(
      events.filter(
        (e) =>
          e.type === "fileChannel.created" &&
          e.payload.channelId === prv.channelId,
      ),
      [
        {
          type: "fileChannel.created",
          payload: { ...destination, channelId: prv.channelId },
          audience: { type: "project", id: projectId },
        },
      ],
    );
    const same = await call(a, "thread.create", {
      ...prv,
      file: destination,
      body: "Renamed channel",
    });
    assert.equal(same.channelId, prv.channelId);
    const publicRows = await call(b, "channel.list", { joinedOnly: false });
    assert(!publicRows.some((c) => c.type === "file"));

    // Reproduce legacy rows and publication-time ties at PostgreSQL's millisecond precision.
    const tiedFile = { projectId, path: "overlap.md" };
    const tiedChannel = await call(a, "fileChannel.ensure", tiedFile);
    const ids = [randomUUID(), randomUUID(), randomUUID()].sort();
    const stamp = "2026-01-10T10:00:00.000Z";
    for (const id of ids.toReversed()) {
      await call(a, "thread.create", {
        ...tiedChannel,
        file: tiedFile,
        fileAnchor: anchor,
        id,
        body: "Overlap",
      });
      await db
        .update(threads)
        .set({
          createdAt: id === ids[2] ? "2026-01-01T10:00:00.000Z" : stamp,
          publishedAt: id === ids[0] ? null : stamp,
        })
        .where(eq(threads.id, id));
    }
    const timeline = await call(b, "thread.listInChannel", tiedChannel);
    const anchors = (await get(b, tiedFile)).anchors;
    assert.deepEqual(
      anchors.map((r) => r.threadId),
      [ids[2], ids[0], ids[1]],
    );
    assert.deepEqual(
      anchors.map((r) => [r.threadId, r.postedAt]),
      timeline.threads.map((r) => [r.id, r.createdAt]),
    );
    assert(anchors.every((r) => Date.parse(r.postedAt) === Date.parse(stamp)));
    await db
      .update(threads)
      .set({ publishedAt: "2026-01-11T10:00:00.000Z" })
      .where(eq(threads.id, ids[2]));
    assert.deepEqual(
      (await get(b, tiedFile)).anchors.map((r) => r.threadId),
      ids,
    );
  } finally {
    await close();
    await rm(directory, { force: true, recursive: true });
  }
});

test("a confirmed regular folder gets no new comment pane (FC-03)", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "file-comment-folder-"));
  const { db, close } = await openDatabase(directory);
  t.after(async () => {
    await close();
    await rm(directory, { force: true, recursive: true });
  });
  const projectId = "folders",
    workspaceId = randomUUID(),
    a = "author";
  await db.insert(workspaces).values({ id: workspaceId, name: "Folders" });
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Folders",
    identifier: "FD",
    repository: "fixture/folders",
    repositoryId: "456",
    defaultBranch: "main",
    visibility: "private",
  });
  await db
    .insert(projectMembers)
    .values({ projectId, userId: a, role: "member" });
  await db
    .insert(repositoryGrants)
    .values({ projectId, memberId: a, login: a, state: "granted" });
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  await db.insert(githubApps).values({
    workspaceId,
    appId: "1",
    clientId: "test",
    clientSecret: "fixture",
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }),
    organization: "fixture",
    installationId: "1",
    callback: "https://example.test/callback",
  });
  const docsSha = "d".repeat(40);
  const trees = {
    main: [{ path: "docs", type: "tree", mode: "040000", sha: docsSha }],
    [docsSha]: [
      { path: "note.md", type: "blob", mode: "100644", sha: "e".repeat(40) },
    ],
  };
  t.mock.method(globalThis, "fetch", async (address) => {
    const url = new URL(address);
    if (url.pathname === "/app/installations/1/access_tokens")
      return Response.json({ token: "fixture" });
    const sha = url.pathname.replace("/repos/fixture/folders/git/trees/", "");
    assert.ok(trees[sha], url.pathname);
    return Response.json({ sha, truncated: false, tree: trees[sha] });
  });
  const registry = new Registry();
  register(registry);
  conversations(registry);
  const call = (name, body) =>
    db.transaction((tx) =>
      registry.commands.get(name).run(body, {
        db: tx,
        actor: { workspaceId, memberId: a, role: "member" },
        emit: async () => {},
      }),
    );
  const folder = { projectId, path: "docs" };
  const refused = (e) => e.code === "invalid_input";
  await assert.rejects(call("fileChannel.ensure", folder), refused);
  const noteFile = { projectId, path: "docs/note.md" };
  const { channelId } = await call("fileChannel.ensure", noteFile);
  // The first post checks the address again, whatever channel ID it carries.
  await assert.rejects(
    call("thread.create", { channelId, file: folder, body: "On the folder" }),
    refused,
  );
  const note = await call("thread.create", {
    channelId,
    file: noteFile,
    body: "On the file",
  });
  await assert.rejects(
    call("thread.share", { threadId: note.id, file: folder }),
    refused,
  );
  // A path missing from the default branch may be a new local file.
  const shared = await call("thread.share", {
    threadId: note.id,
    file: { projectId, path: "docs/new.md" },
  });
  assert.equal(shared.source.id, note.id);
  assert.equal(
    (await db.select().from(channels).where(eq(channels.type, "file"))).length,
    2,
  );
});
