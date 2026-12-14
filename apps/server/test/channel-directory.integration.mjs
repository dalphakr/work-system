import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { withCheckedOrdinaryDdlRead } from "@work-system/db/ordinary-ddl-read";
import { members, workspaces } from "@work-system/db/schema/account";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import { and, eq, sql } from "drizzle-orm";
import { bindMemberViewer } from "../../../packages/db/src/user-sql.ts";
import { context } from "../src/context.ts";
import { principal } from "../src/modules/account/auth.ts";
import { registerChannelLifecycle } from "../src/modules/conversations/channel-lifecycle.ts";
import { registerChannels } from "../src/modules/conversations/channels.ts";
import { Registry } from "../src/registry.ts";
import { signup } from "./directory-session.fixture.mjs";

test("DB-05 channels matches channel.get for all six types across sessions and archive transitions", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "channel-views-"));
  const old = join(dir, "previous");
  await cp(new URL("../../../packages/db/migrations/", import.meta.url), old, {
    recursive: true,
    filter: (p) =>
      !p.endsWith(".sql") || basename(p) < "20261202T0815_channels_view.sql",
  });
  const data = join(dir, "database");
  let host = await openDatabase(data, undefined, { migrationsDir: old });
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  const a = randomUUID(),
    b = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await host.db.insert(workspaces).values([
    { id: a, name: "A" },
    { id: b, name: "B", singleton: false },
  ]);
  const alice = await signup(host, "Alice", a, secret),
    bob = await signup(host, "Bob", a, secret),
    carol = await signup(host, "Carol", a, secret),
    other = await signup(host, "Other", b, secret);
  async function channel(type, name, extra = {}) {
    const id = randomUUID();
    await host.db.insert(channels).values({
      id,
      type,
      name,
      workspaceId: a,
      creatorId: alice.id,
      ...extra,
    });
    return id;
  }
  const when = "2025-12-01T03:04:05.678Z";
  const oldRoom = randomUUID();
  // Use only the columns available before the channel directory migration.
  await host.db.execute(sql`
    insert into work_system_internal.channels
      (id, workspace_id, type, name, creator_id, archived, created_at)
    values (${oldRoom}, ${a}, 'workspace', 'Older', ${alice.id}, true, ${when}::timestamptz)
  `);
  await host.close();
  host = await openDatabase(data, undefined, { release: "a".repeat(40) });
  const room = await channel("workspace", "Room"),
    foreign = await channel("workspace", "Other", {
      workspaceId: b,
      creatorId: other.id,
    });
  async function project(visibility) {
    const id = randomUUID();
    await host.db.insert(projects).values({
      id,
      workspaceId: a,
      name: visibility,
      identifier: visibility,
      repository: "org/" + visibility,
      repositoryId: id,
      visibility,
      defaultBranch: "main",
    });
    await host.db
      .insert(projectMembers)
      .values({ projectId: id, userId: alice.id, role: "owner" });
    return id;
  }
  const pub = await project("public"),
    priv = await project("private");
  const pubRoom = await channel("project", "Public", {
      projectId: pub,
      folderPath: "One",
    }),
    privRoom = await channel("project", "Private", { projectId: priv });
  const dm = await channel("dm", ""),
    group = await channel("group_dm", ""),
    self = await channel("self", "");
  async function joinRoom(id, people) {
    await host.db
      .insert(channelMembers)
      .values(people.map((p) => ({ channelId: id, userId: p.id })));
  }
  await joinRoom(dm, [alice, bob]);
  await joinRoom(group, [alice, carol]);
  await joinRoom(self, [alice]);
  const file = await channel("file", "docs/notes.md", { projectId: pub });
  async function post(privatePost, author, path = []) {
    const id = randomUUID();
    await host.db.insert(threads).values({
      id,
      rootId: path[0] ?? id,
      parentThreadId: path.at(-1),
      path,
      channelId: file,
      authorId: author.id,
      isPrivate: privatePost,
      body: "note",
    });
    return id;
  }
  const registry = new Registry();
  registerChannels(registry);
  registerChannelLifecycle(registry);
  const run = (ctx, name, channelId) =>
    registry.commands.get("channel." + name).run({ channelId }, ctx);
  const authenticated = (who, work) =>
    host.db.transaction(async (db) => {
      const identity = await principal(db, who.state);
      return work(context(db, identity.actor), { db, ...identity });
    });
  const ids = [
    oldRoom,
    room,
    foreign,
    pubRoom,
    privRoom,
    dm,
    group,
    self,
    file,
  ];
  const select = (conn) =>
    conn`select id,type,name,project_id,folder_path,created_at,archived_at from work_system.channels order by id`;
  const listSql =
    "select id,type,name,project_id,folder_path,created_at,archived_at from work_system.channels order by id";
  const checkedList = (conn) =>
    withCheckedOrdinaryDdlRead(conn, listSql, (same, input) => {
      assert.equal(same, conn);
      return same.unsafe(input);
    });
  async function compare(who, expected) {
    return authenticated(who, async (ctx, viewer) => {
      const rows = await host.userSql.withProductViewer(
        viewer,
        "member",
        checkedList,
      );
      assert.deepEqual(
        Array.from(rows, (r) => r.id),
        expected.toSorted(),
      );
      for (const id of ids) {
        const row = rows.find((r) => r.id === id);
        if (!row) {
          await assert.rejects(run(ctx, "get", id), { code: "not_found" });
          continue;
        }
        const c = await run(ctx, "get", id);
        assert.deepEqual(
          [
            row.id,
            row.type,
            row.name,
            row.project_id,
            row.folder_path,
            row.created_at.valueOf(),
          ],
          [
            c.id,
            c.type,
            c.name,
            c.projectId,
            c.folderPath,
            Date.parse(c.createdAt),
          ],
        );
      }
      return rows;
    });
  }
  const common = [oldRoom, room, pubRoom];
  const mine = [...common, privRoom, dm, group, self];
  const oldRows = await compare(alice, mine),
    legacy = oldRows.find((r) => r.id === oldRoom);
  assert.equal(legacy.created_at.toISOString(), when);
  assert.equal(legacy.archived_at, null);
  await compare(bob, [...common, dm]);
  await compare(carol, [...common, group]);
  await compare(other, [foreign]);
  await host.db
    .update(channelMembers)
    .set({ isOpen: false })
    .where(
      and(
        eq(channelMembers.userId, alice.id),
        eq(channelMembers.channelId, dm),
      ),
    );
  await host.db
    .update(members)
    .set({ active: false })
    .where(eq(members.id, bob.id));
  const inactive = await compare(alice, mine);
  assert.equal(inactive.find((r) => r.id === dm).name, "Bob (deactivated)");
  await host.db
    .update(members)
    .set({ active: true })
    .where(eq(members.id, bob.id));
  await host.db
    .update(channels)
    .set({ name: "Team" })
    .where(eq(channels.id, group));
  assert.equal(
    (await compare(alice, mine)).find((r) => r.id === group).name,
    "Team",
  );
  const privateRoot = await post(true, alice);
  await post(false, bob, [privateRoot]);
  await compare(alice, [...mine, file]);
  await compare(bob, [...common, dm]);
  const shared = await post(false, bob);
  await compare(bob, [...common, dm, file]);
  await host.db
    .update(threads)
    .set({ deletedAt: new Date().toISOString() })
    .where(eq(threads.id, shared));
  await compare(bob, [...common, dm]);
  await host.db
    .insert(projectMembers)
    .values({ projectId: priv, userId: bob.id, role: "member" });
  await compare(bob, [...common, dm, privRoom]);
  await host.db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, priv),
        eq(projectMembers.userId, bob.id),
      ),
    );
  await host.db
    .update(projects)
    .set({ archived: true })
    .where(eq(projects.id, pub));
  await host.db
    .delete(channelMembers)
    .where(
      and(eq(channelMembers.channelId, dm), eq(channelMembers.userId, bob.id)),
    );
  await compare(bob, [oldRoom, room]);
  await compare(alice, [...mine, file]);
  const archive = (op) => authenticated(alice, (ctx) => run(ctx, op, room));
  const stamp = async () =>
    (await compare(bob, [oldRoom, room])).find((r) => r.id === room)
      .archived_at;
  await archive("archive");
  const first = await stamp();
  assert.ok(first instanceof Date);
  await archive("archive");
  assert.deepEqual(await stamp(), first);
  await archive("unarchive");
  assert.equal(await stamp(), null);
  await archive("archive");
  assert.ok((await stamp()) > first);
  await authenticated(alice, async (_, viewer) => {
    const none = await host.userSql.withProductViewer(
      viewer,
      "plugin",
      checkedList,
    );
    assert.equal(none.length, 0);
    await host.userSql.run("read", async (conn) => {
      await bindMemberViewer(conn, viewer);
      await conn`select set_config('work_system.channel_viewer',current_setting('work_system.viewer'),true)`;
      assert.equal((await select(conn)).length, 0);
    });
  });
});
