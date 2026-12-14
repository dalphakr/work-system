import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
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

test("reply pages exchange only the two positions of an inverted, verified turn", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-reply-order-"));
  const connection = await openDatabase(directory);
  t.after(async () => {
    await connection.close();
    await rm(directory, { recursive: true, force: true });
  });
  const db = connection.db;
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Tied replies" })
    .returning();
  const memberId = randomUUID();
  await db
    .insert(user)
    .values({ id: memberId, name: "Owner", email: "owner@example.test" });
  const actor = { memberId, workspaceId: workspace.id, role: "owner" };
  await db
    .insert(members)
    .values({ id: memberId, workspaceId: workspace.id, role: "owner" });
  const registry = makeRegistry();
  const call = (name, input) =>
    db.transaction((tx) =>
      registry.commands.get(name).run(input, context(tx, actor)),
    );
  const { id: channelId } = await call("channel.create", { name: "General" });
  const threadId = randomUUID();
  await call("thread.syncPrivate", {
    id: threadId,
    channelId,
    body: "Original",
    kind: "thread",
    revision: 1,
  });
  // The actual 12.7 prompt and answer IDs straddle this ordinary reply.
  const promptId = "03f04a99-9782-4b15-828d-10b83c61bd69";
  const answerId = "01a221ac-53c4-7001-bd6b-45ef88f3bbf3";
  const middle = "02a221ac-53c4-4000-a123-111111111111";
  const at = "2026-11-28T10:21:11.492Z";
  await call("thread.create", {
    id: middle,
    parentThreadId: threadId,
    visibility: "private",
    body: "Concurrent reply",
  });
  await db.update(threads).set({ createdAt: at }).where(eq(threads.id, middle));
  const input = {
    threadId,
    runId: randomUUID(),
    requestId: randomUUID(),
    promptId,
    answerId,
    deviceKey: randomBytes(32).toString("hex"),
    deviceName: "Original device",
    harness: "codex",
    startedAt: at,
    prompt: "Follow-up",
    queueRevision: 1,
    settings: {
      harness: "codex",
      model: "fixture",
      effort: "low",
      permissionMode: "ask",
      planMode: false,
    },
  };
  const ack = await call("aiThread.sendPrompt", input);
  assert.deepEqual(await call("aiThread.sendPrompt", input), ack);
  const expected = [promptId, middle, answerId];
  for (const limit of [1, 2, 3]) {
    const found = [];
    let before;
    do {
      const page = await call("thread.listReplies", {
        threadId,
        limit,
        before,
      });
      found.unshift(...page.threads.map((row) => row.id));
      before = page.nextBefore;
      assert.ok(found.length <= expected.length);
    } while (before);
    assert.deepEqual(found, expected);
  }
  for (const [position, before] of expected.entries()) {
    const page = await call("thread.listReplies", {
      threadId,
      limit: 3,
      before,
    });
    assert.deepEqual(
      page.threads.map((row) => row.id),
      expected.slice(0, position),
    );
  }
});
