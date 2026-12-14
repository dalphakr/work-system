import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openDatabase } from "@work-system/db/connection";
import { withCheckedOrdinaryDdlRead } from "@work-system/db/ordinary-ddl-read";
import { sql } from "drizzle-orm";
import postgres from "postgres";

const release = "a".repeat(40);
const viewQuery = "select amount from ddl_fixture.visible_amount";
const tableQuery = "select amount from ddl_fixture.entries";
const shipped = await readFile(
  new URL("../sql/release-guard.sql", import.meta.url),
  "utf8",
);

const previousGuard = `create or replace function work_system_internal.ws_require_release() returns event_trigger
      language plpgsql set search_path=pg_catalog,pg_temp as $old$
      begin
        if coalesce(current_setting('work_system.release',true),'')='' then raise insufficient_privilege; end if;
      end $old$`;

async function untilBlocked(observer, waiter, blocker) {
  const until = Date.now() + 4000;
  do {
    const [r] =
      await observer`select ${blocker}::int=any(pg_blocking_pids(${waiter}::int)) as blocked`;
    if (r.blocked) return;
    await delay(10);
  } while (Date.now() < until);
  assert.fail("The expected backend did not block");
}

test("DQ-12 guards the check and read together across independent DDL transactions", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ordinary-ddl-read-"));
  let host, admin, writer;
  t.after(async () => {
    try {
      await Promise.all([writer?.end(), admin?.end()]);
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  host = await openDatabase(dir);
  let sent = 0;
  const run = (
    input,
    work = async (conn, checked) => {
      sent++;
      return conn.unsafe(checked);
    },
  ) =>
    host.userSql.run("read", (conn) =>
      withCheckedOrdinaryDdlRead(conn, input, work),
    );
  await assert.rejects(run("select 1"), { reason: "unavailable" });
  assert.equal(sent, 0);
  await host.close();
  host = await openDatabase(dir, undefined, { release });
  const [{ port }] = await host.db.execute(
    sql`select inet_server_port() as port`,
  );
  const url = `postgres://127.0.0.1:${port}/postgres`;
  const opts = {
    max: 1,
    prepare: false,
    onnotice: () => {},
    connection: {
      "work_system.release": "dba-maintenance",
      statement_timeout: 6000,
    },
  };
  admin = postgres(url, {
    ...opts,
    user: "work_system",
    password: await readFile(join(dir, "postgres.secret"), "utf8"),
  });
  const pass = randomBytes(24).toString("hex");
  await admin.unsafe(`create role fixture_owner login password '${pass}'`);
  await admin`create schema ddl_fixture authorization fixture_owner`;
  writer = postgres(url, { ...opts, user: "fixture_owner", password: pass });
  const [{ pid: writerPid, superuser }] =
    await writer`select pg_backend_pid() as pid,rolsuper as superuser from pg_roles where rolname=current_user`;
  assert.equal(superuser, false);
  await writer`grant usage on schema ddl_fixture to ws_sql_reader`;
  await writer`alter default privileges in schema ddl_fixture grant select on tables to ws_sql_reader`;
  await writer`create table ddl_fixture.entries(amount integer)`;
  await writer`insert into ddl_fixture.entries values(1)`;
  await writer`create view ddl_fixture.visible_amount as select amount from ddl_fixture.entries`;

  for (const kind of ["table", "view"])
    await t.test(
      `the independent ${kind} DDL waits until the read transaction ends`,
      async () => {
        let pending;
        try {
          const rows = await host.userSql.run("read", async (conn) => {
            const [{ pid }] = await conn`select pg_backend_pid() as pid`;
            assert.notEqual(pid, writerPid);
            const rows = await withCheckedOrdinaryDdlRead(
              conn,
              viewQuery,
              async (same, input) => {
                assert.equal(same, conn);
                pending = (
                  kind === "view"
                    ? writer`create or replace view ddl_fixture.visible_amount as select amount+10 as amount from ddl_fixture.entries`
                    : writer`alter table ddl_fixture.entries add column label text`
                ).execute();
                pending.catch(() => {});
                await untilBlocked(admin, writerPid, pid);
                return same.unsafe(input);
              },
            );
            // Returning from the helper must not release the transaction lock.
            await untilBlocked(admin, writerPid, pid);
            return rows;
          });
          assert.equal(rows[0].amount, 1);
        } finally {
          await pending;
        }
        if (kind === "view") assert.equal((await run(viewQuery))[0].amount, 11);
        else
          assert.ok(
            (await writer`select label from ddl_fixture.entries`).length,
          );
      },
    );

  await t.test(
    "unqualified lookup retains its object until an independent replacement commits",
    async () => {
      await admin`create view public.fence_totals as select 1 as n`;
      await admin`grant select on public.fence_totals to ws_sql_reader`;
      const [{ pid: adminPid }] = await admin`select pg_backend_pid() as pid`;
      let replacement;
      let original;
      const input = "select n from fence_totals";
      try {
        await run(input, async (conn, checked) => {
          const [{ id, pid }] =
            await conn`select 'fence_totals'::regclass::oid as id,pg_backend_pid() as pid`;
          original = id;
          replacement = admin.begin(async (tx) => {
            await tx`alter view public.fence_totals rename to fence_totals_prior`;
            await tx`create view public.fence_totals as select 2 as n`;
            await tx`grant select on public.fence_totals to ws_sql_reader`;
          });
          replacement.catch(() => {});
          await untilBlocked(writer, adminPid, pid);
          assert.equal((await conn.unsafe(checked))[0].n, 1);
        });
      } finally {
        await replacement;
      }
      await run(input, async (conn, checked) => {
        assert.notEqual(
          (await conn`select 'fence_totals'::regclass::oid as id`)[0].id,
          original,
        );
        assert.equal((await conn.unsafe(checked))[0].n, 2);
      });
    },
  );
  await t.test(
    "the fence covers the member directory definitions and all four source relations",
    async () => {
      const [{ pid: adminPid }] = await admin`select pg_backend_pid() as pid`;
      const dependencies = [
        ["work_system.members", "view"],
        ["work_system_internal.verified_directory_viewer", "view"],
        ...["ws_member", "ws_user", "ws_session", "sql_viewer_key"].map(
          (name) => ["work_system_internal." + name, "table"],
        ),
      ];
      for (const [name, kind] of dependencies) {
        // Only schema metadata, never directory rows or signing key material.
        const [{ id, definition }] = await admin`select c.oid as id,
        case when c.relkind='v' then pg_get_viewdef(c.oid) end as definition
        from pg_class c where c.oid=${name}::regclass`;
        const ddl =
          kind === "view"
            ? `create or replace view ${name} with (security_barrier=true) as
        select * from (${definition.trim().replace(/;$/, "")}) original_rows offset 0`
            : `alter table ${name} add column ddl_fence_fixture integer`;
        let pending;
        try {
          await run("select 1 as n", async (conn, input) => {
            const [{ pid }] = await conn`select pg_backend_pid() as pid`;
            pending = admin.unsafe(ddl).execute();
            pending.catch(() => {});
            await untilBlocked(writer, adminPid, pid);
            const [lock] =
              await writer`select exists(select from pg_locks where pid=${adminPid}
            and locktype='advisory' and not granted and mode='ExclusiveLock'
            and classid=128006 and objid=12 and objsubid=2) as waiting`;
            assert.equal(lock.waiting, true, name);
            assert.equal((await conn.unsafe(input))[0].n, 1);
          });
        } finally {
          await pending;
        }
        if (kind === "view") {
          const [after] =
            await admin`select ${name}::regclass::oid as id,pg_get_viewdef(${name}::regclass) as definition`;
          assert.equal(after.id, id);
          assert.notEqual(after.definition, definition);
          await admin.unsafe(
            `create or replace view ${name} with (security_barrier=true) as ${definition}`,
          );
        } else {
          const [added] =
            await admin`select exists(select from pg_attribute where attrelid=${id}::oid
          and attname='ddl_fence_fixture' and not attisdropped) as present`;
          assert.equal(added.present, true);
          await admin.unsafe(
            `alter table ${name} drop column ddl_fence_fixture`,
          );
        }
      }
    },
  );
  await t.test(
    "an earlier DDL transaction rejects before sending client SQL",
    async () => {
      sent = 0;
      await writer.begin(async (tx) => {
        await tx`create or replace view ddl_fixture.visible_amount as select amount+20 as amount from ddl_fixture.entries`;
        await assert.rejects(run(viewQuery), { reason: "busy" });
        assert.equal(sent, 0);
      });
      assert.equal((await run(viewQuery))[0].amount, 21);
      assert.equal(sent, 1);
    },
  );

  await t.test(
    "two readers share the fence while ordinary DML commits",
    async () => {
      await run(tableQuery, async (first, input) => {
        const before = await first.unsafe(input);
        await run(tableQuery, async (second, checked) => {
          assert.equal(
            (await second.unsafe(checked))[0].amount,
            before[0].amount,
          );
          await writer`update ddl_fixture.entries set amount=2`;
        });
        assert.equal((await first.unsafe(input))[0].amount, 2);
      });
    },
  );

  await t.test(
    "rejection, failed reads and cancelled reads release the fence on rollback",
    async () => {
      const assertReleased = async () =>
        assert.equal(
          (await writer`select pg_try_advisory_xact_lock(128006,12) as ok`)[0]
            .ok,
          true,
        );
      await assert.rejects(run("COMMIT"), { code: "invalid_input" });
      await assertReleased();
      await assert.rejects(run("select 1 / 0"), { code: "22012" });
      await assertReleased();
      await writer.begin(async (tx) => {
        await tx`lock table ddl_fixture.entries in access exclusive mode`;
        const ready = Promise.withResolvers();
        const reading = run(tableQuery, async (conn, input) => {
          const [{ pid }] = await conn`select pg_backend_pid() as pid`;
          ready.resolve(pid);
          return conn.unsafe(input);
        });
        // Propagate an early preflight error rather than waiting on the barrier.
        reading.catch(ready.reject);
        const pid = await ready.promise;
        await untilBlocked(admin, pid, writerPid);
        assert.equal(
          (await admin`select pg_cancel_backend(${pid}) as cancelled`)[0]
            .cancelled,
          true,
        );
        await assert.rejects(reading, { code: "57014" });
        assert.equal(
          (await tx`select pg_try_advisory_xact_lock(128006,12) as ok`)[0].ok,
          true,
        );
      });
      await assertReleased();
      assert.equal((await run(tableQuery))[0].amount, 2);
    },
  );
  await t.test(
    "a stale transaction snapshot or autocommit cannot dispatch a read",
    async () => {
      sent = 0;
      await assert.rejects(
        host.userSql.run("read", async (conn) => {
          await conn`set transaction isolation level repeatable read`;
          return withCheckedOrdinaryDdlRead(conn, "select 1", async () => {
            sent++;
          });
        }),
        { reason: "unavailable" },
      );
      await assert.rejects(
        withCheckedOrdinaryDdlRead(admin, "select 1", async () => {
          sent++;
        }),
        { code: "25P01" },
      );
      assert.equal(sent, 0);
    },
  );
  await t.test(
    "disabled, removed and old guards cannot start a checked read",
    async () => {
      sent = 0;
      await admin`alter event trigger ws_require_release disable`;
      await assert.rejects(run("select 1"), { reason: "unavailable" });
      await admin`drop event trigger ws_require_release`;
      await assert.rejects(run("select 1"), { reason: "unavailable" });
      await admin.begin((tx) => tx.unsafe(shipped).simple());
      await admin.unsafe(previousGuard);
      await assert.rejects(run("select 1"), { reason: "unavailable" });
      assert.equal(sent, 0);
      await Promise.all([writer.end(), admin.end()]);
      writer = undefined;
      admin = undefined;
      await host.close();
      host = await openDatabase(dir, undefined, { release });
      assert.equal((await run("select 1 as n"))[0].n, 1);
    },
  );
});

test("an external DBA can upgrade the read fence without changing existing product startup", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "dba-ddl-read-"));
  let embedded, admin, dba, external, sandbox;
  t.after(async () => {
    try {
      await sandbox?.close();
      await external?.close();
      await dba?.end();
      await admin?.end();
      await embedded?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  embedded = await openDatabase(dir);
  const [{ port }] = await embedded.db.execute(
    sql`select inet_server_port() as port`,
  );
  const url = new URL(`postgres://127.0.0.1:${port}/postgres`);
  url.username = "work_system";
  url.password = await readFile(join(dir, "postgres.secret"), "utf8");
  const opts = {
    max: 1,
    onnotice: () => {},
    connection: { "work_system.release": "dba-install" },
  };
  admin = postgres(url.href, opts);
  const pass = randomBytes(24).toString("hex");
  await admin.unsafe(`create role fence_product login password '${pass}'`);
  await admin`create database fence_external owner fence_product`;
  url.pathname = "/fence_external";
  dba = postgres(url.href, opts);
  url.username = "fence_product";
  url.password = pass;
  await assert.rejects(
    openDatabase(dir, url.href, { release }),
    /administrator to install/,
  );
  await dba`create schema work_system_internal authorization fence_product`;
  await dba.begin(async (tx) => {
    await tx.unsafe(shipped).simple();
    await tx.unsafe(previousGuard);
  });
  // The previous release guard suffices for startup as a non-superuser.
  external = await openDatabase(dir, url.href, { release });
  assert.equal(
    (await external.db.execute(sql`select current_user as role`))[0].role,
    "fence_product",
  );
  await dba`grant create on database fence_external to ws_sql_writer`;
  await dba`grant usage,create on schema public to ws_sql_writer`;
  await dba`grant usage on schema work_system to ws_sql_reader,ws_sql_writer`;
  await dba`grant select on work_system.members to ws_sql_reader,ws_sql_writer`;
  const { userSqlPool } = await import("../src/user-sql.ts");
  sandbox = userSqlPool(
    url.href,
    await readFile(join(dir, "sql-sandbox.secret"), "utf8"),
  );
  let sent = 0;
  const read = () =>
    sandbox.run("read", (conn) =>
      withCheckedOrdinaryDdlRead(conn, "select 1 as n", (same, input) => {
        sent++;
        return same.unsafe(input);
      }),
    );
  assert.equal(await sandbox.available(), true);
  await assert.rejects(read(), { reason: "unavailable" });
  assert.equal(sent, 0);
  await dba.begin((tx) => tx.unsafe(shipped).simple());
  assert.equal((await read())[0].n, 1);
  assert.equal(sent, 1);
});
