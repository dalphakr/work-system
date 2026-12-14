import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { models, workspaces } from "@work-system/db/schema/account";
import { builtinRdbSettings } from "@work-system/db/schema/builtin-rdb";
import { channels } from "@work-system/db/schema/conversations";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { execute, makeRegistry } from "../src/commands.ts";
import { QueryRuntime } from "../src/modules/structured-data/query.ts";
import { signup } from "./directory-session.fixture.mjs";
import { exerciseRowReferences } from "./table-row-references.fixture.mjs";
import { exerciseSortedTies } from "./table-rows-ties.fixture.mjs";

test("original rows use the same viewer and filter for cells, count and page, without capturing identity", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "table-rows-"));
  const host = await openDatabase(dir, undefined, { release: "c".repeat(40) });
  t.after(async () => {
    try {
      await host.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  const { db } = host,
    pg = db.$client;
  const [{ id: rdb }] = await db
    .insert(workspaces)
    .values({ name: "Row pages" })
    .returning();
  const secret = randomBytes(32).toString("hex");
  const a = await signup(host, "row-owner", rdb, secret),
    b = await signup(host, "row-reader", rdb, secret);
  await db.insert(models).values({
    workspaceId: rdb,
    creatorId: a.id,
    modelId: "fixture",
    alias: "local",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const runtime = new QueryRuntime(
    host.userSql,
    rdb,
    "rows",
    new AbortController().signal,
  );
  runtime.activateVerifiedGeneration("rows");
  const reg = makeRegistry(host.userSql.available, runtime);
  const rows = (who, table, extra = {}) =>
    execute(
      db,
      reg,
      "table.rows",
      { rdb, schema: "public", table, ...extra },
      who.state,
    );
  const witnesses = () =>
    pg`select * from work_system_internal.original_row_witness`;
  const original = await witnesses();
  await exerciseSortedTies(pg, rows, b);
  await pg`create table public.sample(n int, grp int, note text, primary key(grp,n) include(note))`;
  await pg`insert into public.sample select n,n%2,case when n=1 then null when n=3 then 'NULL' else '100%_done' end from generate_series(1,207)n`;
  const state = () =>
    pg`select md5(string_agg(row(n,grp,note)::text,',' order by n)) as digest from public.sample`;
  const saved = await state();
  const filters = [
    { column: "n", operator: ">", value: "2" },
    { column: "note", operator: "contains", value: "%_" },
  ];
  const p = await rows(a, "sample", { filters });
  assert.equal(p.row_count, 204);
  assert.equal(p.count_kind, "exact");
  assert.equal(p.rows.length, 100);
  assert.deepEqual(p.rows[0], {
    values: { grp: "0", n: "4", note: "100%_done" },
    row_anchor: {
      columns: [
        { name: "grp", type: "int4" },
        { name: "n", type: "int4" },
      ],
      values: ["0", "4"],
    },
    rowKey: {
      kind: "primary",
      columns: [
        { name: "grp", type: "int4" },
        { name: "n", type: "int4" },
      ],
      oldValues: [
        { text: "0", type: "int4" },
        { text: "4", type: "int4" },
      ],
    },
    branch_status: null,
    thread_count: 0,
  });
  const p2 = await rows(a, "sample", { filters, cursor: p.next_cursor }),
    p3 = await rows(a, "sample", { filters, cursor: p2.next_cursor });
  assert.deepEqual(
    [p2.rows.length, p3.rows.length, p3.next_cursor],
    [100, 4, null],
  );
  assert.equal(
    new Set([...p.rows, ...p2.rows, ...p3.rows].map((r) => r.values.n)).size,
    204,
  );
  assert.deepEqual(
    await rows(b, "sample", {
      filters,
      limit: 1,
      sort: { column: "n", direction: "desc" },
    }).then((p) => p.rows[0].values.n),
    "207",
  );
  await assert.rejects(rows(b, "sample", { filters, cursor: p.next_cursor }), {
    code: "invalid_input",
  });
  await assert.rejects(rows(a, "sample", { cursor: p.next_cursor }), {
    code: "invalid_input",
  });
  assert.equal(
    (
      await rows(a, "sample", {
        filters: [{ column: "note", operator: "is null" }],
      })
    ).rows[0].values.note,
    null,
  );
  assert.equal(
    (
      await rows(a, "sample", {
        filters: [{ column: "note", operator: "=", value: "NULL" }],
      })
    ).rows[0].values.note,
    "NULL",
  );
  await pg`create table public.keyless(k text unique,n integer)`;
  await pg`insert into public.keyless values(null,1),(null,2),('saved',3)`;
  assert.deepEqual(
    (
      await rows(b, "keyless", { sort: { column: "n", direction: "asc" } })
    ).rows.map((r) => r.rowKey?.kind ?? null),
    [null, null, "unique"],
  );
  await pg`create view public.sample_view as select grp,n from public.sample`;
  await pg`create materialized view public.sample_copy as select n from public.sample`;
  await pg`grant select on public.sample,public.sample_copy,public.sample_view to ws_sql_reader`;
  for (const name of ["sample_view", "sample_copy"])
    assert.equal((await rows(a, name)).row_count, 207);
  const general = randomUUID(),
    privateThread = randomUUID(),
    sharedThread = randomUUID();
  await db.insert(channels).values({
    id: general,
    workspaceId: rdb,
    type: "workspace",
    name: "General",
    creatorId: a.id,
  });
  const post = (id, visibility, body) =>
    execute(
      db,
      reg,
      "thread.create",
      { id, channelId: general, visibility, body },
      a.state,
    );
  await db.$client`insert into work_system_internal.channel_members(channel_id,user_id) values(${general},${a.id})`;
  await post(privateThread, "private", "Hidden thread");
  await post(
    sharedThread,
    "public",
    `Read [private title](thread://${privateThread})`,
  );
  const threadPage = (who, filters) =>
    rows(who, "threads", { schema: "work_system", filters });
  const aThreads = await threadPage(a, []),
    bThreads = await threadPage(b, []);
  assert.ok(aThreads.rows.some((r) => r.values.id === privateThread));
  assert.ok(!bThreads.rows.some((r) => r.values.id === privateThread));
  assert.match(
    aThreads.rows.find((r) => r.values.id === sharedThread).values.body,
    /private title/,
  );
  assert.match(
    bThreads.rows.find((r) => r.values.id === sharedThread).values.body,
    /Private conversation/,
  );
  assert.equal(
    (
      await threadPage(b, [
        { column: "body", operator: "contains", value: "private title" },
      ])
    ).row_count,
    0,
  );
  const privateId = randomUUID();
  await db.insert(projects).values({
    id: privateId,
    workspaceId: rdb,
    name: "Alice only",
    visibility: "private",
    identifier: "ROWPAGE",
    repository: "org/private",
    repositoryId: privateId,
    defaultBranch: "main",
  });
  await db
    .insert(projectMembers)
    .values({ projectId: privateId, userId: a.id, role: "owner" });
  const visible = (who) =>
    rows(who, "projects", {
      schema: "work_system",
      filters: [{ column: "id", operator: "=", value: privateId }],
    });
  assert.equal((await visible(a)).rows[0].values.name, "Alice only");
  assert.equal((await visible(b)).row_count, 0);
  await db
    .insert(projectMembers)
    .values({ projectId: privateId, userId: b.id, role: "member" });
  assert.equal((await visible(b)).row_count, 1);
  await db.delete(projectMembers).where(eq(projectMembers.userId, b.id));
  assert.deepEqual(await visible(b), {
    rows: [],
    row_count: 0,
    count_kind: "exact",
    next_cursor: null,
  });
  await pg`revoke select on work_system.projects from ws_sql_reader`;
  assert.equal(await host.userSql.available(), false);
  assert.equal((await visible(a)).row_count, 1);
  assert.equal((await visible(b)).row_count, 0);
  await assert.rejects(
    rows(b, "projects", { schema: "work_system_internal" }),
    { code: "not_found" },
  );
  await pg`create unlogged table public.many(n integer) with (autovacuum_enabled=false)`;
  await pg`insert into public.many select generate_series(1,1000000)`;
  const count = async (extra = {}) => {
    const p = await rows(b, "many", { limit: 1, ...extra });
    return [p.count_kind, p.row_count];
  };
  assert.deepEqual(await count(), ["exact", 1000000]);
  await pg`insert into public.many values(1000001)`;
  assert.deepEqual(await count(), ["lower_bound", 1000000]);
  await pg`analyze public.many`;
  assert.deepEqual(await count(), ["estimated", 1000001]);
  assert.deepEqual(
    await count({ filters: [{ column: "n", operator: ">", value: "0" }] }),
    ["lower_bound", 1000000],
  );
  assert.deepEqual(
    await count({ filters: [{ column: "n", operator: "<", value: "8" }] }),
    ["exact", 7],
  );
  await assert.rejects(rows(a, "sample_view"), { code: "rdb_unavailable" });
  await pg`grant select on work_system.projects to ws_sql_reader`;
  await pg`create view public.project_data as select m.n,p.id from public.many m cross join work_system.projects p`;
  await pg`grant select on public.many,public.project_data to ws_sql_reader`;
  const scoped = (who) =>
    rows(who, "project_data", {
      limit: 1,
      filters: [{ column: "id", operator: "=", value: privateId }],
    });
  await db
    .insert(projectMembers)
    .values({ projectId: privateId, userId: b.id, role: "member" });
  assert.equal((await scoped(b)).count_kind, "lower_bound");
  await db.delete(projectMembers).where(eq(projectMembers.userId, b.id));
  assert.deepEqual(await scoped(b), {
    rows: [],
    row_count: 0,
    count_kind: "exact",
    next_cursor: null,
  });
  assert.equal((await scoped(a)).count_kind, "lower_bound");
  const compareThreadCounts = async () => {
    for (const who of [a, b]) {
      const tables = (
        await execute(
          db,
          reg,
          "table.list",
          { rdb, schema: "work_system" },
          who.state,
        )
      ).tables;
      const productCount = tables.find(
        (t) => t.name === "threads",
      ).estimated_rows;
      assert.equal(productCount, (await threadPage(who, [])).row_count);
      if (await host.userSql.available()) {
        const [{ id }] = await pg`select uuidv7() as id`;
        const signed = await execute(
          db,
          reg,
          "data.query",
          {
            query_id: id,
            rdb,
            sql: "select count(*) from work_system.threads",
          },
          who.state,
        );
        assert.deepEqual(signed.rows, [[String(productCount)]]);
      }
    }
  };
  await exerciseRowReferences({
    db,
    pg,
    rdb,
    a,
    b,
    rows,
    privateId,
    compareThreadCounts,
  });
  await pg`revoke select on work_system.threads from ws_sql_reader`;
  assert.equal(await host.userSql.available(), false);
  await compareThreadCounts();
  await db
    .insert(builtinRdbSettings)
    .values({ workspaceId: rdb, private: true });
  await assert.rejects(rows(b, "many"), { code: "not_found" });
  assert.deepEqual(await state(), saved);
  assert.deepEqual(await witnesses(), original);
});
