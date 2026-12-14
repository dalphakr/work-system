import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { builtinRdbSettings } from "@work-system/db/schema/builtin-rdb";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import { and, eq, sql } from "drizzle-orm";
import { exerciseTableDescribe } from "./table-describe.fixture.mjs";
import { exerciseRowRoutes } from "./table-rows-http.fixture.mjs";

// Uses the live HTTP/MCP server, signed-in sessions and isolated PG from the account test.
export async function exerciseRdbStructure({
  db,
  owner,
  second,
  get,
  rpc,
  actor,
}) {
  const rdb = actor.workspaceId;
  const catalog = db.$client;
  await catalog`create schema catalog_fixture`;
  await catalog`create schema catalog_empty`;
  await catalog`create table catalog_fixture.items(id integer)`;
  await catalog`insert into catalog_fixture.items select generate_series(1,13)`;
  await catalog`comment on table catalog_fixture.items is 'Fixture items'`;
  await catalog`analyze catalog_fixture.items`;
  await catalog`create view catalog_fixture.list as select id from catalog_fixture.items`;
  await catalog`create materialized view catalog_fixture.snapshot as select id from catalog_fixture.items`;
  await catalog`create sequence catalog_empty.seq`;
  const privateId = randomUUID();
  await db.insert(projects).values({
    id: privateId,
    workspaceId: rdb,
    visibility: "private",
    name: "Catalog test",
    identifier: "CATALOG",
    repository: "catalog/test",
    repositoryId: privateId,
    defaultBranch: "main",
  });
  await db
    .insert(projectMembers)
    .values({ projectId: privateId, userId: actor.memberId, role: "owner" });
  const product = { rdb, schema: "work_system" };
  const { token } = await get(second, "auth.delegate", {
    agentId: "catalog-reader",
  });
  const { token: ownerToken } = await get(owner, "auth.delegate", {
    agentId: "structure-owner",
  });
  async function mcp(name, args, credential = token) {
    const res = await rpc(credential, "tools/call", { name, arguments: args });
    assert.equal(res.status, 200);
    return JSON.parse(res.body.result.content[0].text);
  }
  try {
    // No FDW handler or remote connection is needed for catalog-only tests.
    await catalog`create foreign data wrapper describe_fdw`;
    await catalog`create server describe_server foreign data wrapper describe_fdw`;
    await catalog`create foreign table catalog_empty.remote_items(id integer) server describe_server`;
    await catalog`alter table catalog_fixture.items alter column id set default nextval('catalog_empty.seq')`;
    await get(owner, "rdb.refreshStructure", { rdbId: rdb });
    const schemas = await get(owner, "schema.list", { rdb });
    const counts = new Map(schemas.schemas.map((s) => [s.name, s.table_count]));
    assert.equal(counts.get("catalog_fixture"), 3);
    assert.equal(counts.get("catalog_empty"), 0);
    assert.ok(counts.has("public"));
    assert.ok(
      [...counts.keys()].every(
        (name) =>
          !name.startsWith("pg_") &&
          !name.startsWith("work_system_") &&
          name !== "information_schema",
      ),
    );
    assert.deepEqual(
      await mcp("schema_list", {
        rdb: "workspace",
        branch: "original",
        local_changes: [],
      }),
      schemas,
    );
    const listing = await get(second, "table.list", {
      rdb,
      schema: "catalog_fixture",
    });
    assert.deepEqual(
      listing.tables.map((row) => [row.name, row.kind]),
      [
        ["items", "table"],
        ["list", "view"],
        ["snapshot", "materialized_view"],
      ],
    );
    const [items] = listing.tables;
    const [{ oid }] =
      await catalog`select 'catalog_fixture.items'::regclass::oid::bigint::float8 as oid`;
    assert.deepEqual(items, {
      oid,
      name: "items",
      kind: "table",
      description: "Fixture items",
      estimated_rows: 13,
      thread_count: 0,
      branch_status: null,
    });
    assert.deepEqual(
      await mcp("table_list", { rdb, schema: "catalog_fixture" }),
      listing,
    );
    assert.deepEqual(
      await get(owner, "table.list", { rdb, schema: "catalog_empty" }),
      { tables: [] },
    );
    for (const schema of [
      "work_system_internal",
      "work_system_ref",
      "pg_catalog",
      "absent_schema",
    ])
      assert.equal(
        (await second.call("table.list", { rdb, schema })).status,
        404,
      );
    for (const command of ["schema.list", "table.list"]) {
      const args = command === "table.list" ? product : { rdb };
      for (const override of [
        { branch: "issue" },
        { local_changes: [{ name: "new" }] },
      ])
        assert.equal(
          (await second.call(command, { ...args, ...override })).value.error
            .code,
          "invalid_input",
        );
      assert.equal(
        (await second.call(command, { ...args, rdb: randomUUID() })).status,
        404,
      );
    }
    await exerciseRowRoutes({
      catalog,
      get,
      mcp,
      owner,
      second,
      privateId,
      rdb,
    });
    const describe = { rdb, schema: "catalog_fixture", table: "described" };
    const expectedDetail = await exerciseTableDescribe({
      catalog,
      describe,
      owner,
      second,
      get,
      mcp,
    });
    assert.deepEqual(
      await mcp("table_describe", describe, ownerToken),
      expectedDetail,
    );
    const productRows = async (who) =>
      (await get(who, "table.list", product)).tables;
    const baseline = await productRows(second);
    assert.equal(baseline.length, counts.get("work_system"));
    for (const row of baseline) assert.equal(row.kind, "view");
    const asMap = (rows) =>
      new Map(rows.map((row) => [row.name, row.estimated_rows]));
    const before = asMap(baseline);
    assert.equal(
      before.get("members"),
      (await get(second, "member.list", { status: "all" })).members.length,
    );
    assert.ok(
      asMap(await productRows(owner)).get("projects") > before.get("projects"),
    );
    const secondId = (await get(second, "me.get")).member.id;
    await db
      .insert(projectMembers)
      .values({ projectId: privateId, userId: secondId, role: "member" });
    const after = asMap(await productRows(second));
    assert.equal(after.get("projects"), before.get("projects") + 1);
    assert.equal(
      after.get("project_members"),
      before.get("project_members") + 2,
    );
    await db
      .delete(projectMembers)
      .where(
        and(
          eq(projectMembers.projectId, privateId),
          eq(projectMembers.userId, secondId),
        ),
      );
    assert.deepEqual(asMap(await productRows(second)), before);
    assert.deepEqual(asMap((await mcp("table_list", product)).tables), before);
    await db
      .insert(builtinRdbSettings)
      .values({ workspaceId: rdb, private: true });
    for (const [cmd, args] of [
      ["schema.list", { rdb }],
      ["table.list", product],
      ["table.describe", describe],
    ]) {
      assert.equal((await second.call(cmd, args)).status, 404);
      assert.equal(
        (await mcp(cmd.replace(".", "_"), args)).error.code,
        "not_found",
      );
      await get(owner, cmd, args);
    }
    assert.deepEqual(
      await mcp("table_describe", describe, ownerToken),
      expectedDetail,
    );
    await db
      .delete(builtinRdbSettings)
      .where(eq(builtinRdbSettings.workspaceId, rdb));
    assert.equal(
      (await get(owner, "rdb.get", { rdbId: rdb })).sql_setup_required,
      false,
    );
    await db.execute(
      sql`revoke select on work_system.members from ws_sql_reader`,
    );
    try {
      assert.equal(
        (await get(owner, "rdb.get", { rdbId: rdb })).sql_setup_required,
        true,
      );
      assert.deepEqual(await mcp("schema_list", { rdb }), schemas);
      assert.deepEqual(
        await get(owner, "table.describe", describe),
        expectedDetail,
      );
      assert.deepEqual(await mcp("table_describe", describe), expectedDetail);
      assert.deepEqual(
        asMap((await mcp("table_list", product)).tables),
        before,
      );
      assert.deepEqual(
        await get(second, "table.describe", describe),
        expectedDetail,
      );
      assert.deepEqual(
        await mcp("table_describe", describe, ownerToken),
        expectedDetail,
      );
    } finally {
      await db.execute(
        sql`grant select on work_system.members to ws_sql_reader`,
      );
    }
    assert.equal(
      (await get(owner, "rdb.get", { rdbId: rdb })).sql_setup_required,
      false,
    );
  } finally {
    await db
      .delete(builtinRdbSettings)
      .where(eq(builtinRdbSettings.workspaceId, rdb));
    await db.delete(projects).where(eq(projects.id, privateId));
    await catalog`drop schema catalog_fixture cascade`;
    await catalog`drop schema catalog_empty cascade`;
    await catalog`drop foreign data wrapper if exists describe_fdw cascade`;
  }
}
