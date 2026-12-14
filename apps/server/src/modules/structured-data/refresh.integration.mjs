import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  events,
  members,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import { eq, sql } from "drizzle-orm";
import { makeRegistry } from "../../commands.ts";
import { context } from "../../context.ts";
import { refreshIntervalMs } from "./catalog-cache.ts";
import { startStructureRefresh } from "./refresh-job.ts";

test("one committed catalog baseline coordinates manual, scheduled and rolled-back refreshes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "rdb-refresh-"));
  const host = await openDatabase(dir);
  t.after(async () => {
    try {
      await host.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  const { db } = host;
  const [{ id: rdbId }] = await db
    .insert(workspaces)
    .values({ name: "DB-09" })
    .returning();
  const memberId = randomUUID();
  await db
    .insert(user)
    .values({ id: memberId, name: "Owner", email: "refresh@example.test" });
  await db
    .insert(members)
    .values({ id: memberId, workspaceId: rdbId, role: "owner" });
  const actor = { memberId, workspaceId: rdbId, role: "owner" };
  const first = makeRegistry(host.userSql.available);
  const second = makeRegistry(host.userSql.available);
  const run = (name, input, registry = first) =>
    db.transaction((tx) =>
      registry.commands.get(name).run(input, context(tx, actor)),
    );
  const refresh = (registry) =>
    run("rdb.refreshStructure", { rdbId }, registry);
  const tables = async () =>
    (await run("table.list", { rdb: rdbId, schema: "public" })).tables.map(
      (row) => row.name,
    );
  const journal = async () =>
    (
      await db
        .select()
        .from(events)
        .where(eq(events.workspaceId, rdbId))
        .orderBy(events.sequence)
    ).map((row) => row.type);
  // A first visit can start on settings, before either list is opened.
  assert.equal((await run("rdb.get", { rdbId })).sql_setup_required, false);
  await db.$client`revoke select on work_system.members from ws_sql_reader`;
  await db.$client`create table public.refresh_fixture (id int)`;
  const race = await Promise.all([
    refresh(first),
    refresh(second),
    refresh(first),
  ]);
  assert.equal(race.filter((row) => row.schema_changed).length, 1);
  assert.ok(race.every((row) => row.sql_setup_required));
  assert.deepEqual(await journal(), ["rdb.schemaChanged", "rdb.updated"]);
  assert.deepEqual(await tables(), ["refresh_fixture"]);
  // DDL, cached list, signature and both journal writes share the refresh transaction.
  await db.$client`grant select on work_system.members to ws_sql_reader`;
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(
        sql`alter table public.refresh_fixture rename to rolled_back`,
      );
      const reply = await first.commands
        .get("rdb.refreshStructure")
        .run({ rdbId }, context(tx, actor));
      assert.deepEqual(reply, {
        rdbId,
        schema_changed: true,
        sql_setup_required: false,
      });
      throw new Error("Rollback fixture");
    }),
    /Rollback fixture/,
  );
  assert.deepEqual(await tables(), ["refresh_fixture"]);
  assert.deepEqual(await journal(), ["rdb.schemaChanged", "rdb.updated"]);
  assert.deepEqual(await refresh(second), {
    rdbId,
    schema_changed: false,
    sql_setup_required: false,
  });
  assert.deepEqual(await journal(), [
    "rdb.schemaChanged",
    "rdb.updated",
    "rdb.updated",
  ]);
  await db.$client`insert into public.refresh_fixture values (1)`;
  await db.$client`analyze public.refresh_fixture`;
  assert.equal((await refresh(first)).schema_changed, false);
  // Drive the real timer without waiting five minutes. Await shutdown to drain the job.
  t.mock.timers.enable({ apis: ["setInterval"] });
  let sampled = Promise.withResolvers();
  const probe = async () => {
    sampled.resolve();
    return host.userSql.available();
  };
  const stop = startStructureRefresh(db, probe);
  try {
    await sampled.promise;
    // A manual refresh waits on the same workspace lock until startup sampling commits.
    await refresh(first);
    await db.$client`alter table public.refresh_fixture add column label text`;
    sampled = Promise.withResolvers();
    t.mock.timers.tick(refreshIntervalMs);
    await sampled.promise;
  } finally {
    await stop();
    t.mock.timers.reset();
  }
  assert.deepEqual(await journal(), [
    "rdb.schemaChanged",
    "rdb.updated",
    "rdb.updated",
    "rdb.schemaChanged",
  ]);
  assert.equal((await refresh(second)).schema_changed, false);
});
