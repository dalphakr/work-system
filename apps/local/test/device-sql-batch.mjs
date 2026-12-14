import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { postId } from "../src/post-id.ts";
import { Runtime } from "../src/runtime.ts";

// 08 DE-09, DQ-04: a SQL batch that creates a schema, tables in it and rows in
// those tables is recorded at once. The server names the batch's own schema
// and tables by its preview, and the device ties them to what it records.
test("a SQL batch records a new schema, its tables and their rows together", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "device-sql-batch-"));
  const previous = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  const rdb = randomUUID(),
    branch = randomUUID(),
    owner = randomUUID();
  const device = new Runtime();
  t.after(async () => {
    try {
      device.close();
    } finally {
      if (previous === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
      else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = previous;
      await rm(dir, { recursive: true, force: true });
    }
  });
  await device.parent({
    type: "bind",
    serverOrigin: "https://fixture.invalid",
    workspaceId: rdb,
    accountId: owner,
  });
  const scope = {
    rdb,
    branch,
    expectedMemberId: owner,
    expectedWorkspaceId: rdb,
  };
  const read = () => device.command("local.data.getChanges", scope);
  const readAt = "2026-12-07T10:00:00.000Z";
  const preview = () => ({ id: postId(), version: 1, targetId: postId() });
  const column = (name, extra = {}) => ({
    name,
    type: "integer",
    defaultValue: "",
    nullable: true,
    primaryKey: false,
    unique: false,
    ...extra,
  });
  const schemaPreview = preview();
  const table = (name, columns, createdSchema) => ({
    op: "structure",
    targetKind: "table",
    rdbId: rdb,
    branch,
    schemaName: "s1",
    tableName: name,
    name,
    structureReadAt: readAt,
    before: null,
    after: { name, description: "", columns, createdSchema },
  });
  const row = (tableName, createdTable, values) => ({
    op: "insert",
    rdbId: rdb,
    branch,
    schemaName: "s1",
    tableName,
    createdTable,
    structureReadAt: readAt,
    after: Object.fromEntries(
      Object.entries(values).map(([n, text]) => [n, { type: "int4", text }]),
    ),
    primaryKey: ["id"],
  });
  const parentsPreview = preview();
  const childrenPreview = preview();
  const batch = [
    {
      op: "structure",
      targetKind: "schema",
      rdbId: rdb,
      branch,
      schemaName: "s1",
      name: "s1",
      structureReadAt: readAt,
      before: null,
      after: { name: "s1" },
    },
    table(
      "parents",
      [column("id", { nullable: false, primaryKey: true })],
      schemaPreview,
    ),
    table(
      "children",
      [
        column("id", { nullable: false, primaryKey: true }),
        column("parent_id", {
          references: {
            schema: "s1",
            table: "parents",
            column: "id",
            onDelete: "NO ACTION",
          },
        }),
      ],
      schemaPreview,
    ),
    row("parents", parentsPreview, { id: "1" }),
    row("children", childrenPreview, { id: "1", parent_id: "1" }),
  ];
  const initial = await read();
  assert.deepEqual(
    await device.command("local.data.record", {
      ...scope,
      requestId: postId(),
      baseHash: initial.hash,
      changes: batch,
    }),
    { changeCount: 5 },
  );
  const recorded = (await read()).changes;
  const [schema, parents, children, parentRow, childRow] = recorded;
  const ref = (c) => ({ id: c.id, version: c.version, targetId: c.targetId });
  assert.equal(schema.targetKind, "schema");
  assert.deepEqual(parents.after.createdSchema, ref(schema));
  assert.deepEqual(children.after.createdSchema, ref(schema));
  assert.deepEqual(parentRow.createdTable, ref(parents));
  assert.equal(parentRow.targetId, parents.targetId);
  assert.deepEqual(childRow.createdTable, ref(children));
  assert.equal(childRow.targetId, children.targetId);

  // A later batch names the table by the ref the device recorded.
  const later = await read();
  await device.command("local.data.record", {
    ...scope,
    requestId: postId(),
    baseHash: later.hash,
    changes: [row("parents", ref(parents), { id: "2" })],
  });
  const added = (await read()).changes.at(-1);
  assert.deepEqual(added.createdTable, ref(parents));
  assert.equal(added.targetId, parents.targetId);

  // A preview of a table no batch records is still refused.
  const now = await read();
  await assert.rejects(
    device.command("local.data.record", {
      ...scope,
      requestId: postId(),
      baseHash: now.hash,
      changes: [row("missing", preview(), { id: "1" })],
    }),
    { code: "conflict" },
  );
  assert.deepEqual(await read(), now);

  const discards = now.changes.map(({ id, version }) => ({ id, version }));
  const replace = {
    ...scope,
    requestId: postId(),
    baseHash: now.hash,
    discards,
    changes: batch,
  };
  // A stale preview cannot remove the previous schema or any of its rows.
  await assert.rejects(
    device.command("local.data.record", {
      ...replace,
      discards: discards.map((c) => ({ ...c, version: c.version + 1 })),
    }),
    { code: "conflict" },
  );
  assert.deepEqual(await read(), now);
  assert.deepEqual(await device.command("local.data.record", replace), {
    changeCount: 5,
  });
  const rebuilt = await read();
  const [newSchema, newParents, newChildren, newParentRow, newChildRow] =
    rebuilt.changes;
  assert.deepEqual(newParents.after.createdSchema, ref(newSchema));
  assert.deepEqual(newParentRow.createdTable, ref(newParents));
  assert.deepEqual(newChildRow.createdTable, ref(newChildren));
  await device.command("local.data.record", {
    ...scope,
    requestId: postId(),
    baseHash: rebuilt.hash,
    discards: rebuilt.changes.map(({ id, version }) => ({ id, version })),
    changes: [],
  });
  assert.deepEqual((await read()).changes, []);
});
