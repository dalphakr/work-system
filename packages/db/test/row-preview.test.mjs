import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "../src/connection.ts";
import {
  previewOriginalInsert,
  UnsupportedRowPreview,
} from "../src/row-preview.ts";
import { openWriteOverlay } from "../src/write-overlay.ts";

test("a real restricted snapshot reproduces the selected table, constraints and identity", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "row-preview-"));
  const source = await openDatabase(dir, undefined, {
    release: "c".repeat(40),
  });
  const overlay = await openWriteOverlay();
  t.after(async () => {
    try {
      await overlay.close();
      await source.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  const db = source.db.$client;
  await db.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public."Accounts.2026" ("Id" bigint generated always as identity (start with 9007199254740993) primary key,"Label" text not null unique)`;
    await tx`insert into public."Accounts.2026"("Label") values ('first')`;
    await tx`create table public.checked (val int check (val>0))`;
    await tx`create table public.tree (id int primary key, parent int references public.tree(id))`;
    await tx`create table public.hidden (val int)`;
    await tx`revoke select on public.hidden from ws_sql_reader`;
  });
  const target = { schema: "public", table: "Accounts.2026" };
  const run = (t, values) =>
    source.userSql.run("read", (conn) =>
      previewOriginalInsert(conn, overlay, t, values),
    );
  const receipt = await run(target, { Label: "second" });
  const [{ oid }] =
    await db`select 'public."Accounts.2026"'::regclass::oid as oid`;
  assert.ok(Number.isFinite(Date.parse(receipt.structureReadAt)));
  assert.deepEqual(receipt, {
    replayConflicts: [],
    relationOid: oid,
    structureReadAt: receipt.structureReadAt,
    columns: [
      { name: "Id", type: "int8" },
      { name: "Label", type: "text" },
    ],
    row: { Id: "9007199254740994", Label: "second" },
    primaryKey: ["Id"],
    rowKey: {
      kind: "primary",
      columns: [{ name: "Id", type: "int8" }],
      newValues: [{ type: "int8", text: "9007199254740994" }],
    },
  });
  await assert.rejects(run(target, { Label: "first" }), { code: "23505" });
  await assert.rejects(run(target, {}), { code: "23502" });
  // P-272. A CHECK on built-in operators is copied with the table.
  assert.deepEqual(
    (await run({ schema: "public", table: "checked" }, { val: "1" })).row,
    { val: "1" },
  );
  await assert.rejects(
    run({ schema: "public", table: "checked" }, { val: "-1" }),
    { code: "23514" },
  );
  // A reference to the table itself still can't be reproduced.
  await assert.rejects(
    run({ schema: "public", table: "tree" }, { id: "1" }),
    UnsupportedRowPreview,
  );
  await assert.rejects(
    run({ schema: "public", table: "hidden" }, { val: "1" }),
  );
  await assert.rejects(
    run({ schema: "work_system", table: "members" }, { name: "anything" }),
    UnsupportedRowPreview,
  );
  assert.equal(
    (await db`select count(*)::integer as n from public."Accounts.2026"`)[0].n,
    1,
  );
  assert.equal(
    (
      await db`insert into public."Accounts.2026"("Label") values ('original') returning "Id"::text as id`
    )[0].id,
    receipt.row.Id,
  );
});
