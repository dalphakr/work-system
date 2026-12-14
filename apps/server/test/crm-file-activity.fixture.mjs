import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { events } from "@work-system/db/schema/account";
import { channels } from "@work-system/db/schema/conversations";
import { fileThreadActivity } from "@work-system/db/schema/file-activity";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { and, desc, eq, gt } from "drizzle-orm";
import { WebSocket } from "ws";
import { context } from "../src/context.ts";
import { postWithFileComment } from "../src/modules/file-comments/index.ts";

async function replay(origin, client, after, untilId) {
  const socket = new WebSocket(
    origin.replace("http:", "ws:") + "/ws?after=" + after,
    { headers: { cookie: client.cookie } },
  );
  try {
    return await new Promise((resolve, reject) => {
      const received = [];
      const timer = setTimeout(
        () => reject(Error("Missing public thread event")),
        6000,
      );
      socket.once("close", () => {
        clearTimeout(timer);
        reject(Error("Replay closed"));
      });
      socket.once("error", reject);
      socket.on("message", (raw) => {
        const event = JSON.parse(raw);
        received.push(event);
        if (
          event.type === "thread.created" &&
          event.payload.threadId === untilId
        ) {
          clearTimeout(timer);
          resolve(received);
        }
      });
    });
  } finally {
    socket.terminate();
  }
}

export async function installCrm(owner, get) {
  const archive = execFileSync(
    "git",
    [
      "archive",
      "--format=zip",
      "HEAD:apps/local/skills/work-system-plugin/examples/crm",
    ],
    { cwd: new URL("../../../", import.meta.url) },
  );
  const uploadId = randomUUID();
  await get(owner, "attachment.upload", {
    id: uploadId,
    name: "crm.zip",
    size: archive.length,
    offset: 0,
    data: archive.toString("base64"),
  });
  return get(owner, "plugin.add", { source: "package", uploadId, runOn: "server" });
}

export async function exerciseCrmFileActivity({
  crm,
  db,
  origin,
  owner,
  member,
  get,
  fails,
}) {
  const a = await get(owner, "me.get"),
    b = await get(member, "me.get");
  const workspaceId = a.workspace.id,
    projectId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "CRM activity",
    identifier: "CRMACT",
    repositoryId: projectId,
    repository: "fixture/crm-activity",
    visibility: "private",
    defaultBranch: "main",
  });
  for (const [person, role] of [
    [a, "owner"],
    [b, "member"],
  ]) {
    await db
      .insert(projectMembers)
      .values({ projectId, userId: person.member.id, role });
    await db.insert(repositoryGrants).values({
      projectId,
      memberId: person.member.id,
      login: "crm-test",
      state: "granted",
    });
  }
  await get(member, "me.updateProfile", { name: "Anna" });
  const createChannel = (name, folderPath = "") =>
    get(owner, "channel.create", { projectId, name, folderPath });
  const general = await createChannel("general"),
    folder = await createChannel("Sales", "거래처"),
    other = await createChannel("Other");
  const workspaceGeneral = (
    await db
      .select({ id: channels.id })
      .from(channels)
      .where(
        and(
          eq(channels.workspaceId, workspaceId),
          eq(channels.type, "workspace"),
          eq(channels.isDefault, true),
        ),
      )
  )[0];
  const path = "거래처/한빛.company";
  const profile = JSON.parse(
    await readFile(
      new URL(
        "../../local/skills/work-system-plugin/fixtures/crm-project/" +
          path +
          "/profile.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const { viewId, hostContext } = await get(member, "plugin.open", {
    pluginId: crm.id,
    entrypoint: "file",
    projectId,
    filePath: path,
    fileSource: "local",
  });
  assert.equal(hostContext.file.canComment, true);
  const comment = {
    viewId,
    requestId: randomUUID(),
    body: "계약 갱신일 확인 필요\nSecond line",
    anchor: {
      plugin: "crm",
      data: { field: "owner" },
      label: "Owner · " + profile.owner,
    },
  };
  const draft = {
    ...comment,
    requestId: randomUUID(),
    body: "Private CRM note",
    isPrivate: true,
  };
  const list = (channelId, actor = owner, extra = {}) =>
    get(actor, "fileChannel.listActivity", { channelId, ...extra });
  const create = (input) => get(member, "plugin.comments.create", input);
  const changed = "fileChannel.activityChanged";
  const sequence = async () =>
    (
      await db
        .select({ n: events.sequence })
        .from(events)
        .where(eq(events.workspaceId, workspaceId))
        .orderBy(desc(events.sequence))
        .limit(1)
    )[0].n;
  const destinationsSince = async (after) =>
    (
      await db
        .select({ target: events.audience })
        .from(events)
        .where(
          and(
            eq(events.workspaceId, workspaceId),
            eq(events.type, changed),
            gt(events.sequence, after),
          ),
        )
    )
      .map(({ target }) => target.id)
      .sort();
  const after = await sequence();
  await create(draft);
  assert.deepEqual((await list(general.id, member)).items, []);
  assert.deepEqual((await list(folder.id)).items, []);
  await fails(owner, "thread.get", { threadId: draft.requestId }, "not_found");
  const [original, retried] = await Promise.all([
    create(comment),
    create(comment),
  ]);
  assert.equal(original.id, comment.requestId);
  assert.equal(retried.id, original.id);
  const { channelId: fileChannelId } = await get(member, "fileChannel.get", {
    projectId,
    path,
  });
  const expected = {
    threadId: original.id,
    kind: "thread_posted",
    fileChannelId,
    projectId,
    path,
    authorId: b.member.id,
    authorName: "Anna",
    firstLine: "계약 갱신일 확인 필요",
  };
  for (const parent of [general, folder]) {
    const feed = await list(parent.id);
    assert.equal(feed.items.length, 1);
    const { postedAt, ...item } = feed.items[0];
    assert.deepEqual(item, expected);
    const source = (await get(owner, "thread.get", { threadId: item.threadId }))
      .thread;
    assert.equal(source.channelId, fileChannelId);
    assert.equal(postedAt, new Date(source.publishedAt).toISOString());
  }
  for (const parent of [other, workspaceGeneral])
    assert.deepEqual((await list(parent.id)).items, []);
  for (const client of [owner, member]) {
    const messages = await replay(origin, client, after, original.id);
    assert.deepEqual(
      messages
        .filter((m) => m.type === changed)
        .map((m) => m.payload.channelId)
        .sort(),
      [general.id, folder.id].sort(),
    );
    assert.equal(
      messages.some((m) => m.payload.threadId === draft.requestId),
      client === member,
    );
  }
  const actor = { memberId: b.member.id, workspaceId, role: "member" },
    rollbackId = randomUUID();
  const previousSequence = await sequence();
  await assert.rejects(
    db.transaction(async (tx) => {
      await postWithFileComment(context(tx, actor), {
        id: rollbackId,
        channelId: fileChannelId,
        file: { projectId, path },
        body: "Rolled back",
      });
      assert.equal(
        (
          await tx
            .select()
            .from(fileThreadActivity)
            .where(eq(fileThreadActivity.threadId, rollbackId))
        ).length,
        2,
      );
      throw Error("rollback CRM fixture");
    }),
    /rollback CRM fixture/,
  );
  assert.equal(await sequence(), previousSequence);
  assert.deepEqual(
    (await list(general.id)).items.map((x) => x.threadId),
    [original.id],
  );
  // Change the representative between public posts, preserving the first post's destinations.
  await db.transaction(async (tx) => {
    await tx
      .update(channels)
      .set({ isMain: false })
      .where(eq(channels.id, general.id));
    await tx
      .update(channels)
      .set({ isMain: true })
      .where(eq(channels.id, other.id));
  });
  const editFrom = await sequence();
  await create(comment);
  assert.deepEqual(await destinationsSince(editFrom), []);
  await get(member, "thread.update", {
    threadId: original.id,
    body: "Updated first line\nNot in the activity",
  });
  assert.equal(
    (await list(general.id)).items[0].firstLine,
    "Updated first line",
  );
  assert.deepEqual((await list(other.id)).items, []);
  assert.deepEqual(
    await destinationsSince(editFrom),
    [general.id, folder.id].sort(),
  );
  await get(member, "thread.publish", {
    threadId: draft.requestId,
    scope: "thread_only",
  });
  assert.deepEqual(
    (await list(other.id)).items.map((x) => x.threadId),
    [draft.requestId],
  );
  const page = await list(folder.id, owner, { limit: 1 });
  assert.equal(page.items[0].threadId, draft.requestId);
  assert.deepEqual(
    (await list(folder.id, owner, { before: page.nextBefore })).items.map(
      (x) => x.threadId,
    ),
    [original.id],
  );
  const deleteFrom = await sequence();
  await get(member, "thread.delete", { threadId: original.id });
  assert.deepEqual(
    await destinationsSince(deleteFrom),
    [general.id, folder.id].sort(),
  );
  assert.deepEqual((await list(general.id)).items, []);
  assert.equal(
    (
      await db
        .select()
        .from(fileThreadActivity)
        .where(eq(fileThreadActivity.threadId, original.id))
    ).length,
    0,
  );
  await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, a.member.id),
      ),
    );
  await fails(
    owner,
    "fileChannel.listActivity",
    { channelId: other.id },
    "not_found",
  );
  await get(member, "me.updateProfile", { name: b.member.name });
}
