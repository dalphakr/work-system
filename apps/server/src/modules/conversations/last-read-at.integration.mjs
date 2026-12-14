import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { channelMembers } from "@work-system/db/schema/conversations";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";

const isoDateTime = z.iso.datetime({ offset: true });

// 01 R-04: a channel with unread items opens around lastReadAt. The web sends
// channel.get's lastReadAt back as thread.listInChannel around.at, so it has
// to be an ISO date-time the command accepts, in a channel, a DM, and a group
// DM alike.
test("lastReadAt goes out as ISO and opens the timeline around it (01 R-04)", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-last-read-at-"));
  const { db, close } = await openDatabase(directory);
  t.after(async () => {
    await close();
    await rm(directory, { recursive: true, force: true });
  });

  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Last Read" })
    .returning();
  const workspaceId = workspace.id;
  const registry = makeRegistry();
  async function member(name) {
    const memberId = randomUUID();
    const actor = { memberId, workspaceId, role: "member" };
    await db.insert(user).values({
      id: memberId,
      name,
      email: `${name.toLowerCase()}@example.test`,
    });
    await db
      .insert(members)
      .values({ id: memberId, workspaceId, role: "member" });
    return {
      id: memberId,
      run: (command, input = {}) =>
        db.transaction((tx) =>
          registry.commands.get(command).run(input, context(tx, actor)),
        ),
    };
  }
  const reader = await member("Ava");
  const writer = await member("Ben");
  const third = await member("Cleo");

  const channel = await reader.run("channel.create", { name: "design" });
  await writer.run("channel.join", { channelId: channel.id });
  const dm = await reader.run("dm.open", { memberId: writer.id });
  const group = await reader.run("dm.createGroup", {
    memberIds: [writer.id, third.id],
  });

  for (const room of [channel, dm, group]) {
    const post = await writer.run("thread.create", {
      channelId: room.id,
      body: `Unread in ${room.type}`,
    });
    const view = await reader.run("channel.get", { channelId: room.id });
    assert.ok(view.unreadCount > 0, `${room.type} has an unread post`);
    assert.ok(
      isoDateTime.safeParse(view.lastReadAt).success,
      `${room.type} lastReadAt ${view.lastReadAt} is an ISO date-time`,
    );
    const [stored] = await db
      .select({ at: channelMembers.lastReadAt })
      .from(channelMembers)
      .where(
        and(
          eq(channelMembers.channelId, room.id),
          eq(channelMembers.userId, reader.id),
        ),
      );
    assert.equal(Date.parse(view.lastReadAt), Date.parse(stored.at));

    const listed =
      room.type === "workspace"
        ? await reader.run("channel.list", { joinedOnly: true })
        : await reader.run("dm.list");
    const row = listed.find((item) => item.id === room.id);
    assert.equal(row.lastReadAt, view.lastReadAt, `${room.type} list row`);

    const page = await reader.run("thread.listInChannel", {
      channelId: room.id,
      around: { at: view.lastReadAt },
    });
    assert.ok(
      page.threads.some((thread) => thread.id === post.id),
      `${room.type} opens around the last read point`,
    );
  }
});
