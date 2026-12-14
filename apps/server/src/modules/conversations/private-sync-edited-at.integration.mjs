import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { threads } from "@work-system/db/schema/conversations";
import { eq } from "drizzle-orm";
import { makeRegistry } from "../../commands.ts";
import { context } from "../../context.ts";

test("a device upload keeps whichever text of the same post was written later (04 13-8)", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-private-sync-edited-"));
  const connection = await openDatabase(directory);
  t.after(async () => {
    await connection.close();
    await rm(directory, { recursive: true, force: true });
  });
  const db = connection.db;
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Edited elsewhere" })
    .returning();
  const memberId = randomUUID();
  await db
    .insert(user)
    .values({ id: memberId, name: "Owner", email: "owner@example.test" });
  await db
    .insert(members)
    .values({ id: memberId, workspaceId: workspace.id, role: "owner" });
  const registry = makeRegistry();
  const call = (name, input) =>
    db.transaction((tx) =>
      registry.commands
        .get(name)
        .run(
          input,
          context(tx, { memberId, workspaceId: workspace.id, role: "owner" }),
        ),
    );
  const { id: channelId } = await call("channel.create", { name: "General" });
  const id = randomUUID();
  const sync = (revision, body, changedAt) =>
    call("thread.syncPrivate", {
      id,
      channelId,
      body,
      kind: "thread",
      revision,
      ...(changedAt && { changedAt }),
    });
  const stored = async () =>
    (await db.select().from(threads).where(eq(threads.id, id)))[0];
  const minutes = (n) => new Date(Date.now() + n * 60_000).toISOString();

  await sync(1, "Device text", minutes(-10));
  // The member edits the post on another device after this device wrote its next text.
  const written = minutes(-5);
  await call("thread.update", { threadId: id, body: "Edited elsewhere" });
  assert.ok((await stored()).bodyEditedAt);
  assert.deepEqual(await sync(2, "Older device text", written), {
    id,
    revision: 2,
    body: "Edited elsewhere",
  });
  let row = await stored();
  assert.equal(row.body, "Edited elsewhere");
  assert.equal(row.syncRevision, 2);
  // The same upload replayed is acknowledged with the revision it already has.
  assert.equal((await sync(2, "Older device text", written)).revision, 2);

  // Text written after the edit replaces it and records its own time.
  const later = minutes(1);
  assert.deepEqual(await sync(3, "Newer device text", later), {
    id,
    revision: 3,
  });
  row = await stored();
  assert.equal(row.body, "Newer device text");
  assert.equal(Date.parse(row.bodyEditedAt), Date.parse(later));
  // A second device's upload written before that one keeps the newer text.
  assert.equal(
    (await sync(4, "Second device text", minutes(0))).body,
    "Newer device text",
  );

  // A device from before 13-8 sends no time and keeps the earlier behavior.
  assert.deepEqual(await sync(5, "Legacy device text"), { id, revision: 5 });
  assert.equal((await stored()).body, "Legacy device text");

  // Another device publishes the thread while this device edits it offline.
  const offlineEdit = minutes(2);
  const published = await call("thread.publish", {
    threadId: id,
    scope: "with_replies",
  });
  assert.equal(published.editedAt, null);
  // The offline edit was written after the published text and replaces it
  // as a published edit, instead of failing the device's thread.
  assert.deepEqual(await sync(6, "Offline device text", offlineEdit), {
    id,
    revision: 6,
  });
  row = await stored();
  assert.equal(row.isPrivate, false);
  assert.equal(row.body, "Offline device text");
  assert.ok(row.editedAt);
  assert.ok(Date.parse(row.editedAt) > Date.parse(row.publishedAt));
  assert.equal(Date.parse(row.bodyEditedAt), Date.parse(offlineEdit));
  const readerView = await call("thread.get", { threadId: id });
  assert.equal(readerView.thread.body, "Offline device text");
  assert.ok(readerView.thread.editedAt);

  // A published edit made later wins over an upload written before it.
  await call("thread.update", { threadId: id, body: "Published edit" });
  assert.equal(
    (await sync(7, "Stale offline text", minutes(-1))).body,
    "Published edit",
  );
  assert.equal((await stored()).body, "Published edit");

  // An upload without its edit time cannot be ordered against the
  // published text and is still refused.
  await assert.rejects(sync(8, "Legacy offline text"), {
    code: "conflict",
  });
  assert.equal((await stored()).body, "Published edit");
});
