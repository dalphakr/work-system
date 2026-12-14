import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import {
  builtinRdbMembers,
  builtinRdbSettings,
} from "@work-system/db/schema/builtin-rdb";
import { eq, sql } from "drizzle-orm";
import { makeRegistry } from "../../commands.ts";
import { context } from "../../context.ts";
import { scopedCommand } from "../plugins/reads.ts";

test("builtin RDB follows workspace access and checks live SQL readiness only for a readable detail", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "builtin-rdb-"));
  const host = await openDatabase(dir, undefined, { release: "d".repeat(40) });
  t.after(async () => {
    try {
      await host.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  const { db, userSql } = host;
  let probes = 0;
  const registry = makeRegistry(() => {
    probes++;
    return userSql.available();
  });
  const [ws, second] = await db
    .insert(workspaces)
    .values([{ name: "One" }, { name: "Two", singleton: false }])
    .returning();
  async function member(workspace, role) {
    const id = randomUUID();
    await db.insert(user).values({ id, name: id, email: `${id}@example.test` });
    await db.insert(members).values({ id, workspaceId: workspace.id, role });
    const actor = { workspaceId: workspace.id, memberId: id, role };
    return {
      id,
      run: (name, input = {}) =>
        db.transaction((tx) =>
          registry.commands.get(name).run(input, context(tx, actor)),
        ),
    };
  }
  const owner = await member(ws, "owner");
  const outsider = await member(ws, "admin");
  const participant = await member(ws, "member");
  const elsewhere = await member(second, "owner");
  const input = { rdbId: ws.id };
  const initial = {
    id: ws.id,
    name: "workspace",
    display_name: "Workspace",
    kind: "builtin",
    status: "available",
    visibility: "public",
    my_role: "owner",
    can_write: true,
    require_review: true,
  };
  assert.deepEqual(await owner.run("rdb.list", { archived: true }), {
    rdbs: [initial],
  });
  assert.deepEqual(await outsider.run("rdb.list"), {
    rdbs: [{ ...initial, my_role: null, can_write: true }],
  });
  assert.deepEqual(await elsewhere.run("rdb.list"), {
    rdbs: [{ ...initial, id: second.id }],
  });
  await assert.rejects(elsewhere.run("rdb.get", input), {
    code: "not_found",
    status: 404,
  });
  await assert.rejects(owner.run("rdb.list", { workspaceId: second.id }), {
    code: "invalid_input",
  });
  const otherMember = await member(second, "member");
  await elsewhere.run("rdb.addMembers", {
    rdbId: second.id,
    memberIds: [otherMember.id],
  });
  await assert.rejects(
    owner.run("rdb.addMembers", {
      ...input,
      memberIds: [participant.id, otherMember.id],
    }),
    { code: "not_found" },
  );
  assert.equal(
    (
      await owner.run("rdb.removeMember", {
        ...input,
        memberId: otherMember.id,
      })
    ).changed,
    false,
  );
  await assert.rejects(
    owner.run("rdb.setMemberRole", {
      ...input,
      memberId: otherMember.id,
      role: "admin",
    }),
    { code: "not_found" },
  );
  assert.equal((await otherMember.run("rdb.list")).rdbs[0].my_role, "member");
  assert.equal((await participant.run("rdb.list")).rdbs[0].my_role, null);
  assert.equal(probes, 0);
  async function checkSqlSetup(required) {
    for (const [viewer, role] of [
      [owner, "owner"],
      [outsider, null],
    ]) {
      assert.deepEqual(await viewer.run("rdb.get", input), {
        ...initial,
        my_role: role,
        member_count: 1,
        sql_setup_required: required,
      });
    }
  }
  await checkSqlSetup(false);
  await db.execute(
    sql`revoke usage on schema public from public, ws_sql_reader`,
  );
  await checkSqlSetup(true);
  await db.execute(sql`grant usage on schema public to ws_sql_reader`);
  await checkSqlSetup(false);
  await db.insert(builtinRdbSettings).values({
    workspaceId: ws.id,
    private: true,
    requireReview: false,
    displayName: "Internal",
  });
  assert.deepEqual(await outsider.run("rdb.list"), { rdbs: [] });
  await assert.rejects(outsider.run("rdb.get", input), {
    code: "not_found",
    status: 404,
  });
  assert.equal(probes, 6);
  await db
    .insert(builtinRdbMembers)
    .values([{ memberId: owner.id }, { memberId: participant.id }]);
  const privateRow = {
    ...initial,
    visibility: "private",
    display_name: "Internal",
    require_review: false,
    my_role: "member",
  };
  assert.deepEqual(await participant.run("rdb.get", input), {
    ...privateRow,
    member_count: 2,
    sql_setup_required: false,
  });
  await db
    .update(builtinRdbMembers)
    .set({ admin: true })
    .where(eq(builtinRdbMembers.memberId, participant.id));
  assert.equal((await participant.run("rdb.list")).rdbs[0].my_role, "admin");
  await db
    .update(members)
    .set({ active: false })
    .where(eq(members.id, participant.id));
  assert.deepEqual(await participant.run("rdb.list"), { rdbs: [] });
  assert.equal((await owner.run("rdb.get", input)).member_count, 1);
  for (const name of ["rdb.list", "rdb.get"]) {
    await assert.rejects(
      db.transaction((tx) =>
        scopedCommand(
          registry,
          context(tx, {
            memberId: owner.id,
            workspaceId: ws.id,
            role: "owner",
          }),
          { file: false },
          name,
          {},
          [],
        ),
      ),
      { code: "forbidden" },
    );
  }
});

test("upgrading an existing workspace immediately exposes its original owner and default database", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "rdb-upgrade-"));
  const before = join(dir, "previous-migrations");
  const source = fileURLToPath(
    new URL("../../../../../packages/db/migrations/", import.meta.url),
  );
  let host;
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  await mkdir(before);
  for (const file of await readdir(source)) {
    if (
      file.endsWith(".sql") &&
      file < "20261202T0745_builtin_rdb_access.sql"
    ) {
      await copyFile(join(source, file), join(before, file));
    }
  }
  host = await openDatabase(dir, undefined, { migrationsDir: before });
  const [workspace] = await host.db
    .insert(workspaces)
    .values({ name: "Original" })
    .returning();
  const id = randomUUID();
  await host.db
    .insert(user)
    .values({ id, name: "Owner", email: "original@example.test" });
  await host.db
    .insert(members)
    .values({ id, workspaceId: workspace.id, role: "owner" });
  await host.close();
  host = undefined;
  host = await openDatabase(dir);
  const registry = makeRegistry(host.userSql.available);
  const detail = await host.db.transaction((tx) =>
    registry.commands
      .get("rdb.get")
      .run(
        { rdbId: workspace.id },
        context(tx, { memberId: id, workspaceId: workspace.id, role: "owner" }),
      ),
  );
  assert.deepEqual(
    [
      detail.name,
      detail.my_role,
      detail.member_count,
      detail.require_review,
      detail.visibility,
    ],
    ["workspace", "owner", 1, true, "public"],
  );
});
