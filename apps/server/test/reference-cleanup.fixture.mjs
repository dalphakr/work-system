import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { eq } from "drizzle-orm";

async function until(check, timeout = 16000) {
  const end = Date.now() + timeout;
  while (!(await check())) {
    assert.ok(Date.now() < end, "timed out waiting for " + check.name);
    await sleep(100);
  }
}

export async function exerciseReferenceCleanup(t, launch) {
  const dir = await mkdtemp(join(tmpdir(), "anchor-worker-"));
  let host, server;
  t.after(async () => {
    await server?.stop();
    await host?.close();
    await rm(dir, { recursive: true, force: true });
  });
  host = await openDatabase(dir);
  let client = host.db.$client;
  const [{ port }] = await client`select inet_server_port() as port`;
  const password = randomBytes(32).toString("hex");
  await client.unsafe(`create role external_product login password '${password}'`);
  await client`grant usage on schema work_system_internal to external_product`;
  await client`grant select,insert,update,delete on all tables in schema work_system_internal to external_product`;
  const url = `postgres://external_product:${password}@127.0.0.1:${port}/postgres`;
  const workspaceId = randomUUID();
  await host.db.insert(workspaces).values({ id: workspaceId, name: "cleanup" });
  const add = async (id) => {
    await host.db
      .insert(user)
      .values({ id, name: id, email: id + "@example.test" });
    await host.db.insert(members).values({ id, workspaceId, role: "member" });
    await client`insert into public.assignments values (${id}, ${id})`;
  };
  const remove = async (id) => {
    await add(id);
    await host.db.delete(members).where(eq(members.id, id));
  };
  await client`create table public.assignments(label text primary key, member_id text
    references work_system_ref.members(id) on delete set null,
    constraint required_assignment check (label <> 'blocked' or member_id is not null))`;
  const queued = async () =>
    Array.from(
      await client`select id from work_system_internal.reference_anchor_removals order by id`,
      (r) => r.id,
    );
  const connections =
    () => client`select usename,wait_event_type from pg_stat_activity
    where application_name='work-system-anchor-cleanup' and datname=current_database()`;
  await remove("blocked");
  await remove("free");
  server = await launch(dir, url, { WORK_SYSTEM_ANCHOR_CLEANUP_PASSWORD: "" });
  assert.equal((await fetch(server.origin + "/healthz")).status, 200);
  assert.deepEqual(await queued(), ["blocked", "free"]);
  assert.equal((await connections()).length, 0);
  await server.stop();
  server = undefined;

  const roleSql = await readFile(
    new URL(
      "../../../packages/db/sql/reference-cleanup-role.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const workerPassword = randomBytes(32).toString("hex");
  await client.begin(async (tx) => {
    await tx.unsafe(roleSql).simple();
    await tx.unsafe(
      `alter role ws_anchor_cleanup password '${workerPassword}'`,
    );
  });
  const env = { WORK_SYSTEM_ANCHOR_CLEANUP_PASSWORD: workerPassword };
  await client`grant select on work_system_internal.ws_member to ws_anchor_cleanup`;
  server = await launch(dir, url, env);
  await until(async function refusedBroadRole() {
    const [row] = await client`select exists(select from pg_stat_activity where
      application_name='work-system-anchor-cleanup' and state='idle' and lower(query)='rollback') as refused`;
    return row.refused;
  });
  assert.deepEqual(await queued(), ["blocked", "free"]);
  await client`revoke select on work_system_internal.ws_member from ws_anchor_cleanup`;
  await until(async function committedRetryAndDrainedNext() {
    const [state] =
      await client`select count(*)=1 and bool_and(id='blocked' and retry_at>now()) as ready
      from work_system_internal.reference_anchor_removals`;
    return state.ready;
  });
  assert.deepEqual(
    Array.from(await connections(), (r) => r.usename),
    ["ws_anchor_cleanup"],
  );
  assert.equal(
    (
      await client`select member_id from public.assignments where label='free'`
    )[0].member_id,
    null,
  );
  assert.equal(
    (
      await client`select member_id from public.assignments where label='blocked'`
    )[0].member_id,
    "blocked",
  );
  const [acl] =
    await client`select has_table_privilege('ws_anchor_cleanup','work_system_internal.ws_member','SELECT') as product,
    has_table_privilege('ws_anchor_cleanup','public.assignments','UPDATE') as direct_write,
    has_function_privilege('ws_sql_reader','work_system_internal.cleanup_next_reference_anchor()','EXECUTE') as reader`;
  assert.deepEqual(acl, { product: false, direct_write: false, reader: false });
  await client`alter table public.assignments drop constraint required_assignment`;
  // Let PostgreSQL's actual retry_at expire without modifying the queue or clock.
  await until(async function retried() {
    return !(await queued()).length;
  }, 44000);
  assert.equal(
    (
      await client`select member_id from public.assignments where label='blocked'`
    )[0].member_id,
    null,
  );
  // Hold a user row during the next cleanup. SIGTERM must finish the active
  // transaction, leave the following job durable and close the worker login.
  let stopping;
  await add("locked");
  await client.begin(async (tx) => {
    await tx`select * from public.assignments where label='locked' for update`;
    await host.db.delete(members).where(eq(members.id, "locked"));
    await until(async function blockedWorker() {
      return (await connections()).some((r) => r.wait_event_type === "Lock");
    });
    await remove("later");
    stopping = server.stop();
    // Wait until the listener has actually closed before releasing the lock.
    await until(async function listenerClosed() {
      try {
        await fetch(server.origin + "/healthz", {
          headers: { connection: "close" },
        });
        return false;
      } catch {
        return true;
      }
    });
  });
  await stopping;
  server = undefined;
  assert.deepEqual(await queued(), ["later"]);
  assert.equal((await connections()).length, 0);
  server = await launch(dir, url, env);
  await until(async function restarted() {
    return !(await queued()).length;
  });
  await server.stop();
  server = undefined;

  // Switch this isolated data directory back to its embedded startup path.
  // Drop only this fixture's DBA installation so embedded startup provisions it.
  await client`drop owned by ws_anchor_cleanup`;
  await client`drop role ws_anchor_cleanup`;
  await remove("embedded");
  await host.close();
  host = undefined;
  server = await launch(dir, undefined);
  const embeddedSecret = await readFile(
    join(dir, "anchor-cleanup.secret"),
    "utf8",
  );
  assert.match(embeddedSecret, /^[a-f0-9]{64}$/);
  await server.stop();
  server = undefined;
  host = await openDatabase(dir);
  client = host.db.$client;
  assert.deepEqual(await queued(), []);
  assert.equal(
    (
      await client`select member_id from public.assignments where label='embedded'`
    )[0].member_id,
    null,
  );
}
