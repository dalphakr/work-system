import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { withCheckedOrdinaryDdlRead } from "@work-system/db/ordinary-ddl-read";
import { members, workspaces } from "@work-system/db/schema/account";
import {
  builtinRdbMembers,
  builtinRdbSettings,
} from "@work-system/db/schema/builtin-rdb";
import { channels, threads } from "@work-system/db/schema/conversations";
import {
  externalRdbMembers,
  externalRdbs,
} from "@work-system/db/schema/external-rdb";
import { externalTableChannels } from "@work-system/db/schema/table-comments";
import { eq } from "drizzle-orm";
import { context } from "../src/context.ts";
import { principal } from "../src/modules/account/auth.ts";
import { readableChannelRdb } from "../src/modules/structured-data/data-channel-access.ts";
import { signup } from "./directory-session.fixture.mjs";

test("DB-05 (P-310): channels and threads list data channels to the readers of their RDB", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "data-channel-views-"));
  const host = await openDatabase(join(dir, "database"), undefined, {
    release: "a".repeat(40),
  });
  t.after(async () => {
    try {
      await host.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  const ws = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await host.db.insert(workspaces).values({ id: ws, name: "Data" });
  const owner = await signup(host, "Owner", ws, secret),
    admin = await signup(host, "Admin", ws, secret),
    member = await signup(host, "Member", ws, secret);
  await host.db
    .update(members)
    .set({ role: "owner" })
    .where(eq(members.id, owner.id));
  await host.db
    .update(members)
    .set({ role: "member" })
    .where(eq(members.id, member.id));

  async function external(name, ownerId, isPrivate) {
    const id = randomUUID();
    await host.db.insert(externalRdbs).values({
      id,
      workspaceId: ws,
      ownerId,
      name,
      displayName: name,
      private: isPrivate,
      connection: "unused",
      includedSchemas: ["sales"],
      serverVersion: "17.0",
      canWrite: true,
    });
    return id;
  }
  const warehouse = await external("warehouse", member.id, false),
    ledger = await external("ledger", owner.id, true);
  async function channel(type, name, rdbId, table) {
    const id = randomUUID();
    await host.db.insert(channels).values({
      id,
      type,
      name,
      workspaceId: ws,
      creatorId: owner.id,
      rdbId,
    });
    if (table)
      await host.db.insert(externalTableChannels).values({
        channelId: id,
        workspaceId: ws,
        rdbId,
        schemaName: table[0],
        tableName: table[1],
      });
    return id;
  }
  const builtin = [
    await channel("rdb", "Workspace", ws),
    await channel("schema", "public", ws),
    await channel("table", "public.orders", ws),
    await channel("metric_view", "revenue", ws),
  ];
  const shown = [
    await channel("rdb", "warehouse", warehouse),
    await channel("schema", "sales", warehouse),
    await channel("table", "sales.orders", warehouse, ["sales", "orders"]),
    await channel("metric_view", "bookings", warehouse),
  ];
  // DX-03: a schema the Admin no longer shows hides its channels.
  const unshown = [
    await channel("schema", "hr", warehouse),
    await channel("table", "hr.people", warehouse, ["hr", "people"]),
  ];
  const ledgerRoom = await channel("table", "sales.entries", ledger, [
    "sales",
    "entries",
  ]);
  const dataIds = new Set([...builtin, ...shown, ...unshown, ledgerRoom]);

  const posts = new Map();
  for (const id of [builtin[2], shown[2], unshown[1], ledgerRoom]) {
    const post = randomUUID();
    await host.db.insert(threads).values({
      id: post,
      rootId: post,
      path: [],
      channelId: id,
      authorId: owner.id,
      isPrivate: false,
      body: "about this row",
    });
    posts.set(id, post);
  }

  const read = (sql) => (conn) =>
    withCheckedOrdinaryDdlRead(conn, sql, (same, input) => same.unsafe(input));
  async function compare(who, expected) {
    await host.db.transaction(async (db) => {
      const identity = await principal(db, who.state);
      const ctx = context(db, identity.actor);
      const viewer = { db, ...identity };
      const rows = await host.userSql.withProductViewer(
        viewer,
        "member",
        read("select id,type,name,project_id from work_system.channels"),
      );
      const listed = rows.filter((row) => dataIds.has(row.id));
      assert.deepEqual(
        listed.map((row) => row.id).toSorted(),
        expected.toSorted(),
      );
      // The view agrees with the data channel commands (DC-03).
      for (const id of dataIds) {
        const [room] = await db
          .select()
          .from(channels)
          .where(eq(channels.id, id));
        assert.equal(
          !!(await readableChannelRdb(ctx, room)),
          expected.includes(id),
          room.name,
        );
        const row = listed.find((r) => r.id === id);
        if (row)
          assert.deepEqual(
            [row.type, row.name, row.project_id],
            [room.type, room.name, null],
          );
      }
      const posted = await host.userSql.withProductViewer(
        viewer,
        "member",
        read("select id,channel_id from work_system.threads"),
      );
      assert.deepEqual(
        posted
          .filter((row) => dataIds.has(row.channel_id))
          .map((row) => row.id)
          .toSorted(),
        expected
          .filter((id) => posts.has(id))
          .map((id) => posts.get(id))
          .toSorted(),
      );
    });
  }

  await compare(owner, [...builtin, ...shown, ledgerRoom]);
  await compare(admin, [...builtin, ...shown]);
  await compare(member, [...builtin, ...shown]);

  // A private built-in RDB is read by the workspace Owner and its members.
  await host.db
    .insert(builtinRdbSettings)
    .values({ workspaceId: ws, private: true });
  await compare(admin, shown);
  await host.db.insert(builtinRdbMembers).values({ memberId: admin.id });
  await compare(admin, [...builtin, ...shown]);
  await compare(member, shown);
  await compare(owner, [...builtin, ...shown, ledgerRoom]);

  // A private external RDB is read by its members only (DP-03).
  await host.db
    .insert(externalRdbMembers)
    .values({ rdbId: ledger, memberId: member.id });
  await compare(member, [...shown, ledgerRoom]);
  await compare(admin, [...builtin, ...shown]);

  // Showing the schema again brings its channels back (DX-03).
  await host.db
    .update(externalRdbs)
    .set({ includedSchemas: ["sales", "hr"] })
    .where(eq(externalRdbs.id, warehouse));
  await compare(admin, [...builtin, ...shown, ...unshown]);

  // A disconnected RDB leaves the directory (DX-08).
  await host.db
    .update(externalRdbs)
    .set({ archivedAt: new Date() })
    .where(eq(externalRdbs.id, warehouse));
  await compare(admin, builtin);
  await compare(member, [ledgerRoom]);
});
