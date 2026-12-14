import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// This server fixture normally runs from a checkout. Install the same
// transactional DDL fence as a release while exercising the HTTP routes.
export async function exerciseRowRoutes({
  catalog,
  get,
  mcp,
  owner,
  second,
  privateId,
  rdb,
}) {
  const guard = await readFile(
    new URL("../../../packages/db/sql/release-guard.sql", import.meta.url),
    "utf8",
  );
  const tag = (tx) => tx`set local work_system.release='row-route-fixture'`;
  await catalog.begin(async (tx) => {
    await tag(tx);
    await tx.unsafe(guard).simple();
  });
  try {
    const args = {
      rdb,
      schema: "work_system",
      table: "projects",
      filters: [{ column: "id", operator: "=", value: privateId }],
    };
    assert.equal(
      (await get(owner, "table.rows", args)).rows[0].values.id,
      privateId,
    );
    const empty = {
      rows: [],
      row_count: 0,
      count_kind: "exact",
      next_cursor: null,
    };
    assert.deepEqual(await get(second, "table.rows", args), empty);
    assert.deepEqual(await mcp("table_rows", args), empty);
    await catalog.begin(async (tx) => {
      await tag(tx);
      await tx`create table catalog_fixture.target_ref(item text references work_system_ref.projects(id) on delete set null)`;
      await tx`insert into catalog_fixture.target_ref values(${privateId})`;
    });
    const refArgs = { rdb, schema: "catalog_fixture", table: "target_ref" };
    const readable = (await get(owner, "table.rows", refArgs)).rows[0];
    assert.equal(readable.references.item.id, privateId);
    assert.equal(readable.references.item.label, "Catalog test");
    const other = (await mcp("table_rows", refArgs)).rows[0];
    assert.deepEqual(other.references.item, { state: "restricted" });
    assert.equal(other.values.item, privateId);
    const ordinary = {
      rdb,
      schema: "catalog_fixture",
      table: "items",
      limit: 2,
      sort: { column: "id", direction: "desc" },
    };
    const first = await get(second, "table.rows", ordinary);
    assert.deepEqual(
      first.rows.map((r) => r.values.id),
      ["13", "12"],
    );
    assert.deepEqual(
      (
        await mcp("table_rows", { ...ordinary, cursor: first.next_cursor })
      ).rows.map((r) => r.values.id),
      ["11", "10"],
    );
  } finally {
    await catalog.begin(async (tx) => {
      await tag(tx);
      await tx`drop table if exists catalog_fixture.target_ref`;
      await tx`drop event trigger ws_require_release`;
      await tx`drop function work_system_internal.ws_require_release()`;
    });
  }
}
