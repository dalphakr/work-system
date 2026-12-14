import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { agentRunItems } from "@work-system/db/schema/agent-runs";
import { attachmentRefs } from "@work-system/db/schema/conversations";
import {
  projects,
  projectMembers,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { and, eq } from "drizzle-orm";

export async function exerciseImageJournal({
  db,
  owner,
  anotherDevice,
  second,
  get,
  fails,
}) {
  const me = await get(owner, "me.get"),
    other = await get(second, "me.get");
  const projectId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId: me.workspace.id,
    name: "Image journal",
    identifier: "IMGJ",
    visibility: "private",
    repository: "fixture/images",
    repositoryId: projectId,
    defaultBranch: "main",
  });
  for (const [member, role] of [
    [me.member, "owner"],
    [other.member, "member"],
  ]) {
    await db
      .insert(projectMembers)
      .values({ projectId, userId: member.id, role });
    await db
      .insert(repositoryGrants)
      .values({
        projectId,
        memberId: member.id,
        login: member.id,
        state: "granted",
      });
  }
  const { id: channelId } = await get(owner, "channel.create", {
    name: "Image journal",
    projectId,
  });
  const threadId = randomUUID(),
    answerId = randomUUID();
  const sync = (v) =>
    get(owner, "thread.syncPrivate", { channelId, revision: 1, ...v });
  await sync({ id: threadId, kind: "thread", body: "Image journal fixture" });
  const binding = {
    runId: randomUUID(),
    deviceKey: randomBytes(32).toString("hex"),
  };
  const at = new Date().toISOString();
  await get(owner, "agentRun.bind", {
    ...binding,
    answerId,
    threadId,
    startedAt: at,
    harness: "codex",
    deviceName: "Origin",
  });
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl9E+gAAAAASUVORK5CYII=";
  const upload = async () => {
    const id = randomUUID();
    await get(owner, "attachment.upload", {
      id,
      name: "fixture.png",
      offset: 0,
      data: png,
      size: Buffer.from(png, "base64").length,
    });
    return id;
  };
  const generated = await upload(),
    viewed = await upload(),
    unrelated = await upload();
  const link = (id) => "![fixture](attachment://" + id + ")";
  await sync({
    id: randomUUID(),
    kind: "prompt",
    parentThreadId: threadId,
    body: [link(viewed), link(unrelated)].join("\n"),
  });
  const read = (user) => get(user, "agentRun.get", { answerId });
  const row = (seq, kind, extra = {}) => ({
    seq,
    revision: 1,
    at,
    method: "item/completed",
    itemId: "native-" + seq,
    kind: "image",
    detail: { kind, ...extra },
  });
  const gen = row(1, "generation", {
    attachmentId: generated,
    thumbnail: { mimeType: "image/png", data: png },
  });
  const view = row(2, "view", {
    attachmentId: viewed,
    thumbnail: { mimeType: "image/png", data: png },
  });
  const old = {
    ...row(3, "view"),
    kind: "unknown",
    detail: { item: { type: "imageView", path: "/fixture-only/private.png" } },
  };
  const body = [link(generated), link(viewed)].join("\n");
  const update = { ...binding, updateSeq: 1, body, workLog: [gen, view, old] };
  await fails(
    owner,
    "agentRun.update",
    { ...update, workLog: [row(1, "generation", { attachmentId: unrelated })] },
    "invalid_input",
  );
  const ack = await get(owner, "agentRun.update", update);
  assert.deepEqual(await get(owner, "agentRun.update", update), ack);
  const entries = (result) => result.items.map((r) => r.entry.detail);
  assert.deepEqual(entries(await read(anotherDevice)), [
    gen.detail,
    view.detail,
    { kind: "view" },
  ]);
  assert.equal(
    (await get(anotherDevice, "attachment.read", { id: generated, offset: 0 }))
      .data,
    png,
  );
  const extra = and(
    eq(attachmentRefs.attachmentId, viewed),
    eq(attachmentRefs.postId, answerId),
  );
  assert.equal((await db.select().from(attachmentRefs).where(extra)).length, 1);
  await fails(second, "agentRun.get", { answerId }, "not_found");
  await fails(
    second,
    "attachment.read",
    { id: generated, offset: 0 },
    "not_found",
  );
  const oldRow = and(
    eq(agentRunItems.runId, binding.runId),
    eq(agentRunItems.seq, 3),
  );
  const stored = async () =>
    (await db.select().from(agentRunItems).where(oldRow))[0].entry;
  assert.deepEqual((await stored()).detail, { kind: "view" });
  // Restore an actual old row. Both read masking and replay must leave its data intact.
  const legacy = {
    ...old,
    detail: {
      item: {
        type: "imageView",
        path: "/fixture-only/private.png",
        result: png,
      },
    },
  };
  await db.update(agentRunItems).set({ entry: legacy }).where(oldRow);
  await get(owner, "agentRun.update", {
    ...binding,
    updateSeq: 2,
    workLog: [old],
    state: "completed",
  });
  assert.deepEqual((await read(anotherDevice)).items[2].entry.detail, {
    kind: "view",
  });
  assert.deepEqual(await stored(), legacy);
  await get(owner, "thread.publish", {
    threadId,
    scope: "with_replies",
    includeWorkLogs: true,
  });
  const shared = await read(second);
  assert.deepEqual(entries(shared), [
    gen.detail,
    view.detail,
    { kind: "view" },
  ]);
  assert.ok(!JSON.stringify(shared).includes("/fixture-only"));
  assert.equal(
    (await get(second, "attachment.read", { id: generated, offset: 0 })).data,
    png,
  );
  // Keep the image readable via its prompt but remove this answer's extra reference.
  await get(owner, "thread.update", {
    threadId: answerId,
    body: link(generated),
  });
  assert.deepEqual(entries(await read(second)), [
    gen.detail,
    { kind: "view" },
    { kind: "view" },
  ]);
  assert.equal(
    (await get(second, "attachment.read", { id: viewed, offset: 0 })).data,
    png,
  );
  await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, other.member.id),
      ),
    );
  await fails(second, "agentRun.get", { answerId }, "not_found");
  await fails(
    second,
    "attachment.read",
    { id: generated, offset: 0 },
    "not_found",
  );
  assert.equal(
    (await read(anotherDevice)).items[0].entry.detail.attachmentId,
    generated,
  );
}
