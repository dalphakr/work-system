import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { pluginThreadOrigins } from "@work-system/db/schema/plugins";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";

test("only readable posts carry their own recorded plugin byline, with or without an anchor", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-plugin-byline-"));
  const connection = await openDatabase(dir);
  t.after(async () => {
    await connection.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { db } = connection;
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Bylines" })
    .returning();
  const registry = makeRegistry();
  async function member(name) {
    const memberId = randomUUID(),
      workspaceId = workspace.id;
    await db
      .insert(user)
      .values({ id: memberId, name, email: `${name}@example.test` });
    await db
      .insert(members)
      .values({ id: memberId, workspaceId, role: "member" });
    const actor = { memberId, workspaceId, role: "member" };
    return {
      memberId,
      command: (cmd, input) =>
        db.transaction(async (tx) =>
          cmd.output.parse(
            await registry.commands
              .get(cmd.name)
              .run(cmd.input.parse(input), context(tx, actor)),
          ),
        ),
    };
  }
  const anna = await member("Anna"),
    colleague = await member("Reader");
  const room = await anna.command(c.createChannel, { name: "Accounts" });
  await colleague.command(c.joinChannel, { channelId: room.id });
  const post = (body, parentThreadId, visibility) =>
    anna.command(c.createThread, {
      channelId: room.id,
      body,
      parentThreadId,
      visibility,
    });
  const crm = await post("Confirm renewal date");
  const reply = await post("Related account", crm.id);
  const plain = await post("Manual update", crm.id);
  const hidden = await post("Personal note", undefined, "private");
  const hiddenReply = await post("Personal follow-up", hidden.id, "private");
  for (const row of [crm, reply, hidden, hiddenReply])
    await db.insert(pluginThreadOrigins).values({
      threadId: row.id,
      pluginName: "crm",
      displayName: row.isPrivate ? "Internal plugin" : "CRM",
    });
  const read = async (who, id) =>
    (await who.command(c.getThread, { threadId: id })).thread;
  assert.equal((await read(anna, hidden.id)).viaPlugin, "Internal plugin");
  for (const id of [hidden.id, hiddenReply.id])
    await assert.rejects(read(colleague, id), { status: 404 });
  await assert.rejects(
    colleague.command(c.listReplies, { threadId: hidden.id }),
    { status: 404 },
  );
  const channel = (
    await colleague.command(c.listThreads, { channelId: room.id })
  ).threads;
  assert.deepEqual(
    channel.map((r) => [r.id, r.authorId, r.viaPlugin]),
    [[crm.id, anna.memberId, "CRM"]],
  );
  const detail = await colleague.command(c.getThread, { threadId: reply.id });
  assert.deepEqual(
    [detail.thread, ...detail.ancestors].map((r) => r.viaPlugin),
    ["CRM", "CRM"],
  );
  const replies = (await colleague.command(c.listReplies, { threadId: crm.id }))
    .threads;
  assert.equal(replies.find((r) => r.id === reply.id).viaPlugin, "CRM");
  assert.equal(replies.find((r) => r.id === plain.id).viaPlugin, null);
  assert.equal((await read(colleague, plain.id)).viaPlugin, null);
  await anna.command(c.deleteThread, { threadId: reply.id });
  const deleted = (
    await colleague.command(c.listReplies, { threadId: crm.id })
  ).threads.find((r) => r.id === reply.id);
  assert.equal(deleted?.viaPlugin ?? null, null);
});
