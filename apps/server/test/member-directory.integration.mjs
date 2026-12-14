import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  members,
  session,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import { checkStructuredRead } from "@work-system/db/structured-read";
import { eq } from "drizzle-orm";
import { bindMemberViewer } from "../../../packages/db/src/user-sql.ts";
import { context } from "../src/context.ts";
import { readMemberDirectory } from "../src/member-directory.ts";
import { principal } from "../src/modules/account/auth.ts";
import { requests } from "../src/modules/account/request.ts";
import { signup } from "./directory-session.fixture.mjs";

test("DB-05 authenticates the two workspace directories on one reused SQL backend", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "members-view-"));
  const primary = join(dir, "primary");
  let host = await openDatabase(primary);
  t.after(async () => {
    await host?.close();
    await rm(dir, { recursive: true, force: true });
  });
  const a = randomUUID(),
    b = randomUUID();
  await host.db.insert(workspaces).values([
    { id: a, name: "A" },
    { id: b, name: "B", singleton: false },
  ]);
  const secret = randomBytes(32).toString("hex");
  const alice = await signup(host, "Alice", a, secret),
    bob = await signup(host, "Bob", b, secret);
  await host.db.insert(user).values({
    id: "former",
    name: "Former",
    email: "former@example.test",
    image: "/api/avatars/former?v=1",
  });
  await host.db
    .insert(members)
    .values({ id: "former", workspaceId: a, role: "member", active: false });
  async function read(who) {
    return host.db.transaction(async (db) => {
      const { actor, sessionId } = await principal(db, who.state);
      return requests.run({ ...who.state, sessionId }, () =>
        readMemberDirectory(host.userSql, context(db, actor)),
      );
    });
  }
  async function checkedRows(c, expected) {
    // Fixed SELECTs are controls supplied by the fixture. The preflight itself
    // only inspects metadata and returns no rows.
    await checkStructuredRead(
      c,
      "select id,name from work_system.members order by id",
    );
    const actual = await c`select id,name from work_system.members order by id`;
    await checkStructuredRead(
      c,
      "select count(*) as n from work_system.members",
    );
    const [count] = await c`select count(*) as n from work_system.members`;
    assert.deepEqual(Array.from(actual, (row) => row.name).sort(), expected);
    assert.equal(count.n, String(expected.length));
  }
  const anonymous = () =>
    host.userSql.run("read", async (c) => {
      const [r] =
        await c`select pg_backend_pid() as pid, current_user as role, (select count(*)::int from work_system.members) as count`;
      await checkedRows(c, []);
      assert.equal(r.count, 0);
      assert.equal(r.role, "ws_sql_reader");
      return r.pid;
    });
  const pid = await anonymous();
  const rows = await read(alice);
  assert.deepEqual(rows.map((r) => r.name).sort(), ["Alice", "Former"]);
  assert.deepEqual(Object.keys(rows[0]), [
    "id",
    "name",
    "email",
    "avatar_url",
    "role",
    "status",
    "created_at",
  ]);
  const former = rows.find((r) => r.id === "former");
  assert.equal(former.status, "deactivated");
  assert.equal(former.role, "member");
  assert.equal(former.email, "former@example.test");
  assert.equal(former.avatar_url, "/api/avatars/former?v=1");
  assert.ok(former.created_at);
  assert.deepEqual(
    (await read(bob)).map((r) => [r.id, r.status]),
    [[bob.id, "active"]],
  );
  assert.equal(await anonymous(), pid);
  const sessions = await host.db
    .$client`select pid from pg_stat_activity where application_name='work-system-user-sql'`;
  assert.deepEqual(
    Array.from(sessions, (r) => r.pid),
    [pid],
  );

  // Compare the production signer’s receipt with the same receipt in the next transaction.
  const { sessionId } = await host.db.transaction((db) =>
    principal(db, alice.state),
  );
  const [key] = await host.db
    .$client`select key_hex from work_system_internal.sql_viewer_key`;
  async function checkSession(who, expected) {
    return host.db.transaction(async (db) => {
      const identity = await principal(db, who.state);
      return host.userSql.run("read", async (c) => {
        await bindMemberViewer(c, { db, ...identity });
        await checkedRows(c, expected);
        const [receipt] =
          await c`select current_setting('work_system.viewer') as signature`;
        return receipt.signature;
      });
    });
  }
  const receipt = await checkSession(alice, ["Alice", "Former"]);
  await host.userSql.run("read", async (c) => {
    await c`select set_config('work_system.viewer_session',${sessionId},true),set_config('work_system.viewer',${receipt},true)`;
    await checkedRows(c, []);
  });
  await checkSession(bob, ["Bob"]);
  assert.deepEqual(
    Array.from(
      await host.db.transaction((db) =>
        host.userSql.readMembers({
          db,
          sessionId,
          actor: { workspaceId: b, memberId: bob.id },
        }),
      ),
    ),
    [],
  );
  await assert.rejects(
    host.userSql.run(
      "read",
      (c) => c`select key_hex from work_system_internal.sql_viewer_key`,
    ),
    (e) => e.code === "42501",
  );
  const [rights] = await host.db
    .$client`select c.reloptions, has_table_privilege('ws_sql_writer',c.oid,'INSERT,UPDATE,DELETE') as writable
    from pg_class c where c.oid='work_system.members'::regclass`;
  assert.ok(rights.reloptions.includes("security_barrier=true"));
  assert.equal(rights.writable, false);
  await assert.rejects(
    host.db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`update work_system.members set name=name where false`;
    }),
    (e) => ["42501", "55000"].includes(e.code),
  );
  await host.close();
  host = undefined;
  const restoredDir = join(dir, "restored");
  await cp(primary, restoredDir, { recursive: true, verbatimSymlinks: true });
  host = await openDatabase(restoredDir);
  assert.deepEqual(
    (await read(bob)).map((r) => r.id),
    [bob.id],
  );
  const [restored] = await host.db
    .$client`select key_hex from work_system_internal.sql_viewer_key`;
  assert.ok(
    restored.key_hex === key.key_hex,
    "installation key survives closed-copy restore",
  );
  await host.db
    .update(members)
    .set({ active: false })
    .where(eq(members.id, alice.id));
  await assert.rejects(read(alice), (e) => e.code === "unauthenticated");
  const bobIdentity = await host.db.transaction((db) =>
    principal(db, bob.state),
  );
  await host.db.delete(session).where(eq(session.id, bobIdentity.sessionId));
  const ended = await host.db.transaction((db) =>
    host.userSql.readMembers({ db, ...bobIdentity }),
  );
  assert.equal(ended.length, 0);
});
