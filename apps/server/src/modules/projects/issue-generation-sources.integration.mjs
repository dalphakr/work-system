import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { channels, threads } from "@work-system/db/schema/conversations";
import { eq } from "drizzle-orm";
import { context } from "../../context.ts";
import { canUseIssueSources, issuePrompt } from "./generation.ts";

test("saved Issue inputs retain their original text and recheck readable sources for old and new jobs", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-issue-sources-"));
  const { db, close } = await openDatabase(directory);
  t.after(async () => {
    await close();
    await rm(directory, { recursive: true, force: true });
  });
  const actor = {
    workspaceId: randomUUID(),
    memberId: randomUUID(),
    role: "member",
  };
  const channelId = randomUUID(),
    rootId = randomUUID(),
    replyId = randomUUID();
  await db.insert(channels).values({
    id: channelId,
    workspaceId: actor.workspaceId,
    type: "project",
    name: "General",
    creatorId: actor.memberId,
  });
  const [root] = await db
    .insert(threads)
    .values({
      id: rootId,
      channelId,
      rootId,
      path: [],
      isPrivate: false,
      body: "Original Issue",
      authorId: actor.memberId,
    })
    .returning();
  const reply = {
    id: replyId,
    channelId,
    rootId,
    parentThreadId: rootId,
    path: [rootId],
    isPrivate: false,
    body: "Original context",
    authorId: randomUUID(),
  };
  await db.insert(threads).values(reply);
  const saved = await db.transaction((tx) =>
    issuePrompt(context(tx, actor), root, true, ["title", "priority"]),
  );
  const legacy = { ...saved, sourceThreadIds: null };
  const canRead = (job) =>
    db.transaction((tx) => canUseIssueSources(context(tx, actor), root, job));
  assert.deepEqual(saved.sourceThreadIds, [rootId, replyId]);
  assert.match(saved.prompt, /Original context/);
  await db
    .update(threads)
    .set({ body: "Edited context" })
    .where(eq(threads.id, replyId));
  for (const job of [saved, legacy]) assert.equal(await canRead(job), true);
  await db
    .update(threads)
    .set({ isPrivate: true })
    .where(eq(threads.id, replyId));
  for (const job of [saved, legacy]) assert.equal(await canRead(job), false);
  await db
    .update(threads)
    .set({ isPrivate: false, deletedAt: new Date().toISOString() })
    .where(eq(threads.id, replyId));
  for (const job of [saved, legacy]) assert.equal(await canRead(job), false);
});
