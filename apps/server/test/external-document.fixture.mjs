import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock } from "node:test";
import { channelMembers, channels } from "@work-system/db/schema/conversations";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";

export async function publishedWarehouse(ctx) {
  const { db, pg, workspaceId, a, b, invoke } = ctx;
  const projectId = randomUUID(),
    channelId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    identifier: "EXT",
    name: "Warehouse reports",
    repository: "fixture/ext",
    repositoryId: "1",
    defaultBranch: "main",
    visibility: "public",
  });
  await db.insert(projectMembers).values([
    { projectId, userId: a.id, role: "owner" },
    { projectId, userId: b.id, role: "member" },
  ]);
  await db.insert(repositoryGrants).values(
    [a, b].map((member) => ({
      projectId,
      memberId: member.id,
      login: member.id,
      state: "granted",
    })),
  );
  await db.insert(channels).values({
    id: channelId,
    workspaceId,
    type: "project",
    name: "General",
    projectId,
    creatorId: a.id,
  });
  await db
    .insert(channelMembers)
    .values([a, b].map((member) => ({ channelId, userId: member.id })));
  async function publish(sql, rdb = "warehouse") {
    const id = (await pg`select uuidv7() id`)[0].id;
    const body = ["```sql orders connection=" + rdb, sql, "```"].join("\n");
    await invoke(a, "thread.create", { id, channelId, body });
    return async (member, overrides = {}) =>
      invoke(member, "docQuery.run", {
        query_id: (await pg`select uuidv7() id`)[0].id,
        source: { kind: "thread", threadId: id },
        block: "orders",
        sql,
        rdb,
        ...overrides,
      });
  }
  const read = await publish("select id,label from sales.orders order by id");
  // The seed transaction has published its counters. Each external reader
  // disconnects before the next observation. Count both scan strategies.
  const scans = async () =>
    Number(
      (
        await ctx.warehouse`
    select seq_scan + coalesce(idx_scan, 0) as scans from pg_stat_user_tables
    where schemaname='sales' and relname='orders'`
      )[0].scans,
    );
  const baseline = await scans();
  const first = await read(a);
  const firstScans = await scans();
  assert.ok(firstScans > baseline);
  // Exercise a statistics flush between observations without another read.
  // A pending index build scan would look like a cache miss here.
  await ctx.warehouse`select pg_catalog.pg_stat_force_next_flush()`;
  assert.equal((await read(a)).resultAt, first.resultAt);
  assert.equal(await scans(), firstScans);
  const refreshed = await read(a, { fresh: true });
  assert.notEqual(refreshed.resultAt, first.resultAt);
  const refreshedScans = await scans();
  assert.ok(refreshedScans > firstScans);
  assert.equal((await read(a)).resultAt, refreshed.resultAt);
  assert.equal(await scans(), refreshedScans);
  assert.notEqual((await read(b)).resultAt, refreshed.resultAt);
  assert.ok((await scans()) > refreshedScans);
  // The fixture hosts both databases on one cluster. End the simulated cache
  // lifetime at the real clock, so a session-activity write at +60s cannot
  // invalidate the remote snapshot independently of the expiry being tested.
  let now = Date.now() - 300_000;
  const clock = mock.method(Date, "now", () => now);
  try {
    const renewed = await read(a, { fresh: true });
    const count = await scans();
    now += 299_999;
    assert.equal((await read(a)).resultAt, renewed.resultAt);
    assert.equal(await scans(), count);
    now += 1;
    assert.notEqual((await read(a)).resultAt, renewed.resultAt);
    assert.ok((await scans()) > count);
  } finally {
    clock.mock.restore();
  }
  await ctx.warehouse`update sales.orders set label='changed' where id=1`;
  assert.deepEqual((await read(a)).rows[0], ["1", "changed"]);
  await ctx.warehouse`update sales.orders set label='first' where id=1`;
  await read(a);
  await ctx.warehouse`revoke select on sales.orders from qa_reader`;
  try {
    await assert.rejects(read(a));
  } finally {
    await ctx.warehouse`grant select on sales.orders to qa_reader`;
  }
  assert.deepEqual((await read(a)).rows, first.rows);
  assert.deepEqual(
    first.columns.map((c) => [c.name, c.type]),
    [
      ["id", "integer"],
      ["label", "text"],
    ],
  );
  assert.deepEqual(first.rows, [
    ["1", "first"],
    ["2", null],
    ["3", "last"],
  ]);
  assert.deepEqual((await read(b)).rows, first.rows);
  const count = await publish("select count(*) as total from sales.orders");
  assert.deepEqual((await count(b)).rows, [["3"]]);
  await assert.rejects(read(a, { sql: "select * from sales.orders" }), {
    code: "conflict",
  });
  await assert.rejects((await publish("select * from public.orders"))(a), {
    code: "not_found",
  });
  await assert.rejects(
    (await publish("select label from sales.orders; delete from sales.orders"))(
      a,
    ),
    { code: "read_only" },
  );
  await assert.rejects(
    (await publish("select pg_catalog.current_database() from sales.orders"))(
      a,
    ),
    { code: "invalid_input" },
  );
  const earlierPolicy = await publish(
    "select pg_catalog.current_database() from sales.orders; delete from sales.orders",
  );
  await assert.rejects(
    earlierPolicy(a),
    (error) =>
      error.code === "invalid_input" && error.details.statement_index === 1,
  );
  assert.deepEqual((await count(b)).rows, [["3"]]);
  return { read, publish };
}
