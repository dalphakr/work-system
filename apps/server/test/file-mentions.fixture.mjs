import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import { threadFileMentions } from "@work-system/db/schema/file-comments";
import { and, eq } from "drizzle-orm";

export async function exerciseFileMentions({
  db,
  get,
  fails,
  owner,
  second,
  anotherDevice,
  channelId,
}) {
  const me = await get(owner, "me.get"),
    reader = await get(second, "me.get");
  const projectId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    identifier: "MENT",
    name: "Mention fixture",
    workspaceId: me.workspace.id,
    repository: "fixture/mentions",
    repositoryId: projectId,
    defaultBranch: "main",
    visibility: "private",
  });
  await db.insert(projectMembers).values([
    { projectId, userId: me.member.id, role: "owner" },
    { projectId, userId: reader.member.id, role: "member" },
  ]);
  const a = { ordinal: 0, projectId, path: "drafts/only-local.md", line: 12 };
  const b = { ordinal: 1, projectId, path: "notes/only-local.md" };
  const id = randomUUID(),
    thread = { threadId: id };
  const body = "First [[only-local]], then [[only-local]].";
  const input = { id, body, channelId, file_mentions: [a, b] };
  const read = async (who) => (await get(who, "thread.get", thread)).thread;
  const files = async (who) =>
    (await get(who, "thread.listFiles", thread)).files.map((f) => f.path);
  const backlinks = async (path) =>
    (await get(second, "file.listMentions", { projectId, path })).threads.map(
      (t) => t.id,
    );
  await get(owner, "thread.create", input);
  assert.deepEqual(
    (await get(anotherDevice, "thread.create", input)).file_mentions,
    [a, b],
  );
  await fails(
    owner,
    "thread.create",
    { ...input, file_mentions: [{ ...a, path: b.path }, b] },
    "conflict",
  );
  assert.deepEqual((await read(second)).file_mentions, [a, b]);
  const swapped = [
    { ...b, ordinal: 0 },
    { ...a, ordinal: 1 },
  ];
  const edit = (body, selected) =>
    get(anotherDevice, "thread.update", {
      ...thread,
      body,
      ...(selected && { file_mentions: selected }),
    });
  await edit(body, swapped);
  const again = await read(second);
  assert.deepEqual(again.file_mentions, swapped);
  await edit(body, swapped);
  assert.equal((await read(second)).editedAt, again.editedAt);
  const marker = "Moved: ";
  await edit(marker + body);
  assert.deepEqual((await read(second)).file_mentions, swapped);
  for (const invalid of [
    [{ ...a, ordinal: 2 }],
    [{ ...a, path: "other.md" }],
    [a, { ...a, path: b.path }],
    [{ ...a, projectId: randomUUID() }],
  ]) {
    await fails(
      owner,
      "thread.update",
      { ...thread, body: "Must roll back " + body, file_mentions: invalid },
      "invalid_input",
    );
    assert.equal((await read(second)).body, marker + body);
    assert.deepEqual((await read(second)).file_mentions, swapped);
  }
  assert.deepEqual(await files(second), [a.path, b.path]);
  assert.ok((await backlinks(a.path)).includes(id));
  assert.ok((await backlinks(b.path)).includes(id));
  await edit("then [[only-local]].");
  assert.deepEqual((await read(second)).file_mentions, [a]);
  assert.deepEqual(await files(second), [a.path]);
  assert.ok(!(await backlinks(b.path)).includes(id));
  const rootId = randomUUID(),
    answerId = randomUUID(),
    runId = randomUUID();
  await get(owner, "thread.syncPrivate", {
    channelId,
    id: rootId,
    kind: "thread",
    revision: 1,
    body: "Explain this line",
  });
  const deviceKey = randomBytes(32).toString("hex");
  const queued = {
    threadId: rootId,
    answerId,
    runId,
    deviceKey,
    projectId,
    deviceName: "Origin",
    harness: "codex",
    startedAt: new Date().toISOString(),
    promptId: randomUUID(),
    prompt: "Explain",
    requestId: randomUUID(),
    queueRevision: 1,
    settings: {
      harness: "codex",
      model: null,
      effort: null,
      permissionMode: "ask",
      planMode: false,
    },
  };
  await get(owner, "aiThread.sendPrompt", queued);
  await get(owner, "agentRun.claimQueued", {
    runId,
    deviceKey,
    expectedRevision: 1,
    requestId: randomUUID(),
  });
  const answerBody =
    "[Outside](/another/root/private.ts:7) [Source](src/app.ts:12)";
  await get(owner, "agentRun.update", {
    runId,
    deviceKey,
    updateSeq: 1,
    body: answerBody,
    state: "completed",
  });
  await fails(second, "thread.get", { threadId: answerId }, "not_found");
  await get(owner, "thread.publish", {
    threadId: rootId,
    scope: "with_replies",
  });
  const answer = async (who) =>
    (await get(who, "thread.get", { threadId: answerId })).thread;
  assert.deepEqual((await answer(second)).file_mentions, [
    { ordinal: 1, projectId, path: "src/app.ts", line: 12 },
  ]);
  assert.ok((await backlinks("src/app.ts")).includes(answerId));
  assert.ok(!(await backlinks("another/root/private.ts")).includes(answerId));
  await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, reader.member.id),
      ),
    );
  assert.equal((await answer(second)).body, answerBody);
  assert.deepEqual((await answer(second)).file_mentions ?? [], []);
  assert.deepEqual(
    (await get(second, "thread.listFiles", { threadId: rootId })).files,
    [],
  );
  assert.equal((await read(second)).body, "then [[only-local]].");
  assert.deepEqual((await read(second)).file_mentions ?? [], []);
  assert.deepEqual(await files(second), []);
  await fails(
    second,
    "file.listMentions",
    { projectId, path: a.path },
    "not_found",
  );
  assert.deepEqual((await read(owner)).file_mentions, [a]);
  await edit("No mentions");
  assert.equal(
    (
      await db
        .select()
        .from(threadFileMentions)
        .where(eq(threadFileMentions.threadId, id))
    ).length,
    0,
  );
}
