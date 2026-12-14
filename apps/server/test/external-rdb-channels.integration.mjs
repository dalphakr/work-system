import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  events,
  members,
  models,
  workspaces,
} from "@work-system/db/schema/account";
import { channels } from "@work-system/db/schema/conversations";
import { externalRdbs } from "@work-system/db/schema/external-rdb";
import { metricViews } from "@work-system/db/schema/metrics";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { externalTableChannels } from "@work-system/db/schema/table-comments";
import { and, eq, inArray, sql } from "drizzle-orm";
import { execute, makeRegistry } from "../src/commands.ts";
import { checkExternalDatabases } from "../src/modules/structured-data/external-rdb-health.ts";
import { signup } from "./directory-session.fixture.mjs";
import { openStoppableExternalRdbFixture } from "./external-rdb-outage.fixture.mjs";

test("DC-01~DC-11 / DP / DX-06 / DX-08 external PostgreSQL data channels, row threads, hierarchy, sharing, revocation, disconnect and outage", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "external-rdb-channels-"));
  const host = await openDatabase(dir, undefined, { release: "a".repeat(40) });
  const ext = await openStoppableExternalRdbFixture();
  t.after(async () => {
    try {
      await ext.close();
    } finally {
      try {
        await host.close();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  const { db } = host;
  const ws = randomUUID();
  const secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: ws, name: "ExternalChannels" });
  const a = await signup(host, "Owner", ws, secret);
  const b = await signup(host, "Member", ws, secret);
  await db.update(members).set({ role: "owner" }).where(eq(members.id, a.id));
  await db.update(members).set({ role: "member" }).where(eq(members.id, b.id));
  await db.insert(models).values({
    workspaceId: ws,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });

  // Create a public project + project channel for DC-11 tests.
  const projectId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId: ws,
    name: "Core",
    identifier: "COR",
    repository: "example/fixture",
    repositoryId: "fixture",
    visibility: "public",
    defaultBranch: "main",
  });
  await db.insert(projectMembers).values([
    { projectId, userId: a.id, role: "owner" },
    { projectId, userId: b.id, role: "member" },
  ]);
  await db.insert(repositoryGrants).values([
    { projectId, memberId: a.id, login: "owner", state: "granted" },
    { projectId, memberId: b.id, login: "member", state: "granted" },
  ]);

  // Also create a builtin table with the same name (`sales.orders`) to prove isolation.
  await host.db.$client.begin(async (c) => {
    await c`set local role ws_sql_writer`;
    await c`create schema sales`;
    await c`create table sales.orders(id int primary key, label text)`;
    await c`insert into sales.orders values (1, 'builtin-first')`;
  });

  const reg = makeRegistry(host.userSql.available);
  const cmd = (who, name, input) => execute(db, reg, name, input, who.state);

  const general = await cmd(a, "channel.create", { name: "general" });
  const projectChan = await cmd(a, "channel.create", {
    name: "core-dev",
    projectId,
  });

  // Connect one public external RDB and one private external RDB.
  const { rdbId: pubRdb } = await cmd(a, "rdb.connect", {
    name: "warehouse",
    display_name: "Warehouse",
    visibility: "public",
    connection: ext.writer,
    included_schemas: ["sales"],
  });
  const { rdbId: privRdb } = await cmd(a, "rdb.connect", {
    name: "secret_warehouse",
    display_name: "Secret Warehouse",
    visibility: "private",
    connection: ext.writer,
    included_schemas: ["sales"],
  });

  // Seed Metric View definitions on both external RDBs.
  const pubMetricId = randomUUID();
  await db.insert(metricViews).values([
    {
      id: pubMetricId,
      workspaceId: ws,
      rdbId: pubRdb,
      name: "sales_metrics",
      yaml: "base: sales.orders\nmetrics:\n  order_count:\n    sql: count(*)\n",
      updatedBy: a.id,
    },
    {
      id: randomUUID(),
      workspaceId: ws,
      rdbId: privRdb,
      name: "secret_metrics",
      yaml: "base: sales.orders\nmetrics:\n  secret_count:\n    sql: count(*)\n",
      updatedBy: a.id,
    },
  ]);

  const rdbAddr = { rdb: pubRdb };
  const schemaAddr = { rdb: pubRdb, schema: "sales" };
  const tableAddr = { rdb: pubRdb, schema: "sales", table: "orders" };
  const metricAddr = { rdb: pubRdb, metric_view: "sales_metrics" };
  const row1Anchor = {
    columns: [{ name: "id", type: "int4" }],
    values: ["1"],
  };

  // 1. DC-01 zero-write reads on all 4 external channel types.
  for (const addr of [rdbAddr, schemaAddr, tableAddr, metricAddr]) {
    const infoA = await cmd(a, "dataChannel.get", addr);
    const infoB = await cmd(b, "dataChannel.get", addr);
    assert.equal(infoA.channelId, null);
    assert.equal(infoA.canPost, true);
    assert.equal(infoA.threadCount, 0);
    assert.equal(infoB.channelId, null);
    assert.equal(infoB.canPost, false);
  }
  assert.equal(await db.$count(externalTableChannels), 0);
  // B cannot post or ensure before joining the public external RDB.
  await assert.rejects(cmd(b, "dataChannel.ensure", tableAddr), {
    code: "forbidden",
  });
  await assert.rejects(
    cmd(b, "thread.create", { data_channel: tableAddr, body: "nope" }),
    { code: "forbidden" },
  );

  // 2. First posts materialize channels, row anchors, and DC-02 parent channels/events.
  const rowPost = await cmd(a, "thread.create", {
    data_channel: tableAddr,
    row_anchor: row1Anchor,
    body: `Checking external order 1 with [@Member](member://${b.id})`,
  });
  assert.deepEqual(rowPost.row_anchor, row1Anchor);
  assert.equal(rowPost.row_deleted, false);
  const tableChannelId = rowPost.channelId;

  // Builtin table of the exact same schema.table stays completely isolated.
  const builtinInfo = await cmd(a, "dataChannel.get", {
    rdb: ws,
    schema: "sales",
    table: "orders",
  });
  assert.equal(builtinInfo.channelId, null);
  assert.equal(builtinInfo.threadCount, 0);
  const builtinRoot = await cmd(a, "thread.create", {
    data_channel: { rdb: ws, schema: "sales", table: "orders" },
    body: "Builtin sales.orders note",
  });
  assert.notEqual(builtinRoot.channelId, tableChannelId);

  // Verify table.rows and table.list report external thread counts.
  const extRows = await cmd(b, "table.rows", tableAddr);
  assert.equal(extRows.rows[0].thread_count, 1);
  assert.equal(extRows.rows[1].thread_count, 0);
  const extTables = await cmd(b, "table.list", schemaAddr);
  assert.equal(
    extTables.tables.find((row) => row.name === "orders").thread_count,
    1,
  );

  // Verify DC-02 parent channels (Schema + RDB) materialized and contain child events.
  const tableGet = await cmd(b, "dataChannel.get", tableAddr);
  assert.equal(tableGet.channelId, tableChannelId);
  assert.equal(tableGet.threadCount, 1);
  const [{ channelId: schemaChannelId }, { channelId: rdbChannelId }] =
    tableGet.parents;
  assert.ok(schemaChannelId);
  assert.ok(rdbChannelId);

  const schemaEvents = await cmd(b, "thread.listInChannel", {
    channelId: schemaChannelId,
    subChannels: "events",
  });
  assert.ok(schemaEvents.events.some((e) => e.threadId === rowPost.id));
  assert.equal(
    schemaEvents.events.find((e) => e.threadId === rowPost.id)
      .sourceChannelName,
    "sales.orders",
  );
  // Ensure builtin post did NOT leak into external RDB parent feed.
  const rdbFeed = await cmd(b, "thread.listInChannel", {
    channelId: rdbChannelId,
    subChannels: "threads",
  });
  assert.ok(rdbFeed.threads.some((row) => row.id === rowPost.id));
  assert.ok(!rdbFeed.threads.some((row) => row.id === builtinRoot.id));

  // Metric View channel + Schema channel + RDB channel posts.
  const metricPost = await cmd(a, "thread.create", {
    data_channel: metricAddr,
    body: "Metric discussion on external warehouse",
  });
  const metricInfo = await cmd(b, "dataChannel.get", metricAddr);
  assert.equal(metricInfo.channelId, metricPost.channelId);
  assert.equal(metricInfo.threadCount, 1);
  assert.equal(metricInfo.parents[0].channelId, rdbChannelId);

  const rdbEventsAfterMetric = await cmd(b, "thread.listInChannel", {
    channelId: rdbChannelId,
    subChannels: "events",
  });
  assert.ok(
    rdbEventsAfterMetric.events.some((e) => e.threadId === metricPost.id),
  );

  // B joins public external RDB and posts a reply + top-level schema post.
  await cmd(b, "rdb.join", { rdbId: pubRdb });
  const replyByB = await cmd(b, "thread.create", {
    channelId: tableChannelId,
    parentThreadId: rowPost.id,
    body: "B reply on row 1",
  });
  assert.equal(replyByB.parentThreadId, rowPost.id);
  const schemaPostByB = await cmd(b, "thread.create", {
    data_channel: schemaAddr,
    body: "Schema post by B",
  });
  assert.equal(schemaPostByB.channelId, schemaChannelId);
  const rdbPostByB = await cmd(b, "thread.create", {
    data_channel: rdbAddr,
    body: "RDB root post by B",
  });
  assert.equal(rdbPostByB.channelId, rdbChannelId);

  // Verify channel.get returns dataTarget + tableTarget with external RDB metadata.
  const tableRoom = await cmd(b, "channel.get", { channelId: tableChannelId });
  assert.deepEqual(tableRoom.tableTarget, {
    rdb: pubRdb,
    schema: "sales",
    table: "orders",
    rdbDisplayName: "Warehouse",
    exists: true,
  });
  assert.deepEqual(tableRoom.dataTarget, {
    rdb: pubRdb,
    rdbDisplayName: "Warehouse",
  });
  const metricRoom = await cmd(b, "channel.get", {
    channelId: metricPost.channelId,
  });
  assert.deepEqual(metricRoom.dataTarget, {
    rdb: pubRdb,
    rdbDisplayName: "Warehouse",
  });

  // Verify Notifications, Search, Context for public external RDB.
  const bNotes = await cmd(b, "notification.list", {});
  const mentionNote = bNotes.find((n) => n.thread.id === rowPost.id);
  assert.ok(mentionNote);
  assert.equal(mentionNote.location, "Warehouse > sales > orders");

  const searchRes = await cmd(b, "search.threads", {
    query: "Checking external order",
  });
  assert.equal(searchRes.results.length, 1);
  assert.equal(searchRes.results[0].location, "Warehouse > sales > orders");

  const chanCtx = await cmd(b, "context.getChannel", {
    channelId: tableChannelId,
  });
  assert.deepEqual(chanCtx.location, {
    type: "table",
    channelId: tableChannelId,
    rdbId: pubRdb,
    rdbName: "Warehouse",
    schema: "sales",
    table: "orders",
  });
  const metricCtx = await cmd(b, "context.getChannel", {
    channelId: metricPost.channelId,
  });
  assert.deepEqual(metricCtx.location, {
    type: "metric_view",
    channelId: metricPost.channelId,
    rdbId: pubRdb,
    rdbName: "Warehouse",
    metricView: "sales_metrics",
  });

  // 3. Private external RDB: hidden from B across all endpoints, then invite + revoke.
  const privTableAddr = { rdb: privRdb, schema: "sales", table: "orders" };
  const privPost = await cmd(a, "thread.create", {
    data_channel: privTableAddr,
    body: `Top secret external alpha note for [@Member](member://${b.id})`,
  });
  // B cannot see private RDB channel, thread, search, notifications, or context.
  await assert.rejects(cmd(b, "dataChannel.get", privTableAddr), {
    status: 404,
  });
  await assert.rejects(
    cmd(b, "channel.get", { channelId: privPost.channelId }),
    { status: 404 },
  );
  await assert.rejects(cmd(b, "thread.get", { threadId: privPost.id }), {
    status: 404,
  });
  assert.equal(
    (await cmd(b, "search.threads", { query: "Top secret external alpha" }))
      .results.length,
    0,
  );
  assert.ok(
    !(await cmd(b, "notification.list", {})).some(
      (n) => n.thread.id === privPost.id,
    ),
  );
  await assert.rejects(cmd(b, "context.getThread", { threadId: privPost.id }), {
    status: 404,
  });

  // DC-10 & DC-11: Share targets include external RDBs; sharing private external post warns & locks for B.
  const shareTargets = await cmd(a, "thread.shareTargets", {
    threadId: privPost.id,
  });
  const pubTarget = shareTargets.rdbs.find((r) => r.id === pubRdb);
  const privTarget = shareTargets.rdbs.find((r) => r.id === privRdb);
  const builtinTarget = shareTargets.rdbs.find((r) => r.id === ws);
  assert.ok(pubTarget);
  assert.ok(privTarget);
  assert.ok(builtinTarget);
  // Public destinations have viewers (B) who cannot read private external RDB.
  assert.equal(pubTarget.has_viewers_without_access, true);
  assert.equal(builtinTarget.has_viewers_without_access, true);
  assert.equal(privTarget.has_viewers_without_access, false);
  const projectTarget = shareTargets.channels.find(
    (c) => c.id === projectChan.id,
  );
  assert.equal(projectTarget.has_viewers_without_access, true);

  // Share a workspace post into external RDB channel (DC-10).
  const wsPost = await cmd(a, "thread.create", {
    channelId: general.id,
    body: "Workspace announcement to share into external RDB",
  });
  const sharedToExt = await cmd(a, "thread.share", {
    threadId: wsPost.id,
    shareId: randomUUID(),
    data_channel: rdbAddr,
    body: "Sharing into Warehouse",
  });
  assert.equal(sharedToExt.channelId, rdbChannelId);
  assert.equal(sharedToExt.source?.id, wsPost.id);

  // DC-11: Create issue in project from private external RDB thread with empty body.
  const createdIssue = await cmd(a, "thread.share", {
    threadId: privPost.id,
    shareId: randomUUID(),
    channelId: projectChan.id,
    body: "",
    issue: {},
  });
  assert.ok(createdIssue.issue.identifier.startsWith("COR-"));
  assert.equal(createdIssue.issue.title, "Untitled issue");
  // B opens the created Issue -> sees locked card (shared: true, source: null).
  const issueAsB = await cmd(b, "thread.get", { threadId: createdIssue.id });
  assert.equal(issueAsB.thread.shared, true);
  assert.equal(issueAsB.thread.source, null);
  // A opens the created Issue -> sees original source card.
  const issueAsA = await cmd(a, "thread.get", { threadId: createdIssue.id });
  assert.equal(issueAsA.thread.source?.id, privPost.id);

  // Invite B to private external RDB -> B gets mention notice, then revoke -> notice & access gone.
  await cmd(a, "rdb.addMembers", { rdbId: privRdb, memberIds: [b.id] });
  const privPost2 = await cmd(a, "thread.create", {
    data_channel: privTableAddr,
    body: `Invited mention for [@Member](member://${b.id})`,
  });
  assert.ok(
    (await cmd(b, "notification.list", {})).some(
      (n) => n.thread.id === privPost2.id,
    ),
  );
  await cmd(a, "rdb.removeMember", { rdbId: privRdb, memberId: b.id });
  assert.ok(
    !(await cmd(b, "notification.list", {})).some(
      (n) => n.thread.id === privPost2.id,
    ),
  );
  await assert.rejects(cmd(b, "thread.get", { threadId: privPost2.id }), {
    status: 404,
  });
  const revokedEvents = await db
    .select()
    .from(events)
    .where(
      and(eq(events.workspaceId, ws), eq(events.type, "rdb.accessRevoked")),
    );
  assert.ok(revokedEvents.length >= 1);

  // 4. DC-08 external row key change / deletion & re-insertion.
  await ext.warehouse`delete from sales.orders where id = 1`;
  const rowDeletedView = await cmd(a, "thread.get", { threadId: rowPost.id });
  assert.equal(rowDeletedView.thread.row_deleted, true);
  // Re-inserting same PK clears Row deleted.
  await ext.warehouse`insert into sales.orders values (1, 'reborn')`;
  const rowRestoredView = await cmd(a, "thread.get", { threadId: rowPost.id });
  assert.equal(rowRestoredView.thread.row_deleted, false);

  // 5. DC-05 external Table rename + Refresh follows OID and preserves channel & threads.
  await ext.warehouse`alter table sales.orders rename to orders_v2`;
  const refreshed = await cmd(b, "rdb.refreshStructure", { rdbId: pubRdb });
  assert.equal(refreshed.schema_changed, true);
  const renamedAddr = { rdb: pubRdb, schema: "sales", table: "orders_v2" };
  const renamedInfo = await cmd(b, "dataChannel.get", renamedAddr);
  assert.equal(renamedInfo.channelId, tableChannelId);
  assert.equal(renamedInfo.threadCount, 1);
  const renamedRoom = await cmd(b, "channel.get", {
    channelId: tableChannelId,
  });
  assert.equal(renamedRoom.name, "sales.orders_v2");
  assert.deepEqual(renamedRoom.tableTarget, {
    rdb: pubRdb,
    schema: "sales",
    table: "orders_v2",
    rdbDisplayName: "Warehouse",
    exists: true,
  });
  // Restore table name for subsequent outage/disconnect tests.
  await ext.warehouse`alter table sales.orders_v2 rename to orders`;
  assert.equal(
    (await cmd(a, "rdb.refreshStructure", { rdbId: pubRdb })).schema_changed,
    true,
  );

  // 6. DX-08 Disconnect preserves channels & threads and Reconnect restores them.
  await cmd(a, "rdb.disconnect", { rdbId: pubRdb });
  await assert.rejects(cmd(a, "dataChannel.get", tableAddr), { status: 404 });
  await assert.rejects(cmd(a, "channel.get", { channelId: tableChannelId }), {
    status: 404,
  });
  await assert.rejects(cmd(a, "thread.get", { threadId: rowPost.id }), {
    status: 404,
  });
  assert.equal(
    (await cmd(a, "search.threads", { query: "Checking external order" }))
      .results.length,
    0,
  );
  // Rows are still preserved in DB!
  assert.ok(
    (await db.$count(
      channels,
      inArray(channels.id, [tableChannelId, schemaChannelId, rdbChannelId]),
    )) === 3,
  );
  // Reconnect restores everything intact!
  await cmd(a, "rdb.reconnect", { rdbId: pubRdb });
  assert.equal((await cmd(a, "dataChannel.get", tableAddr)).threadCount, 1);
  assert.equal(
    (await cmd(b, "thread.get", { threadId: rowPost.id })).thread.id,
    rowPost.id,
  );
  assert.equal(
    (await cmd(b, "search.threads", { query: "Checking external order" }))
      .results.length,
    1,
  );

  // 7. DX-06 External PG outage & recovery.
  await ext.stop();
  await db
    .update(externalRdbs)
    .set({ checkedAt: null, checkId: null })
    .where(eq(externalRdbs.id, pubRdb));
  await checkExternalDatabases(db);
  assert.equal(
    (await cmd(a, "rdb.get", { rdbId: pubRdb })).status,
    "unavailable",
  );

  // Existing channels & threads remain readable without false deleted/row_deleted flags.
  assert.equal(
    (await cmd(a, "dataChannel.get", rdbAddr)).channelId,
    rdbChannelId,
  );
  assert.equal(
    (await cmd(a, "dataChannel.get", tableAddr)).channelId,
    tableChannelId,
  );
  assert.equal(
    (await cmd(a, "dataChannel.get", metricAddr)).channelId,
    metricPost.channelId,
  );
  const outageRoom = await cmd(a, "channel.get", { channelId: tableChannelId });
  assert.equal(outageRoom.tableTarget.exists, true);
  const outageRowThread = await cmd(a, "thread.get", { threadId: rowPost.id });
  assert.equal(outageRowThread.thread.row_deleted, undefined);

  // Plain comment & reply to existing channel work during outage.
  const outagePlainPost = await cmd(a, "thread.create", {
    data_channel: tableAddr,
    body: "Note posted during external PG outage",
  });
  assert.equal(outagePlainPost.channelId, tableChannelId);

  // Row-anchored post and unstored table channel fail with rdb_unavailable (503).
  await assert.rejects(
    cmd(a, "thread.create", {
      data_channel: tableAddr,
      row_anchor: row1Anchor,
      body: "Cannot verify row during outage",
    }),
    { code: "rdb_unavailable", status: 503 },
  );
  await assert.rejects(
    cmd(a, "dataChannel.get", {
      rdb: pubRdb,
      schema: "sales",
      table: "unopened_table",
    }),
    { code: "rdb_unavailable", status: 503 },
  );

  // Recover external PG and verify full functionality returns.
  await ext.start();
  await db
    .update(externalRdbs)
    .set({ checkedAt: null, checkId: null })
    .where(eq(externalRdbs.id, pubRdb));
  await checkExternalDatabases(db);
  assert.equal(
    (await cmd(a, "rdb.get", { rdbId: pubRdb })).status,
    "available",
  );
  const recoveredRowThread = await cmd(a, "thread.get", {
    threadId: rowPost.id,
  });
  assert.equal(recoveredRowThread.thread.row_deleted, false);
  const postAfterRecovery = await cmd(a, "thread.create", {
    data_channel: tableAddr,
    row_anchor: row1Anchor,
    body: "Row comment after recovery",
  });
  assert.equal(postAfterRecovery.row_deleted, false);
});
