import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepareOriginalRowTracking } from "@work-system/db/original-row-edits";
import { builtinRdbSettings } from "@work-system/db/schema/builtin-rdb";
import { channelMembers } from "@work-system/db/schema/conversations";
import {
  projectIssues,
  projectMembers,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { postId } from "../../local/src/post-id.ts";
import { Runtime } from "../../local/src/runtime.ts";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

async function withTwoDevices(t, run) {
  const dirA = await mkdtemp(join(tmpdir(), "ren-con-a-"));
  const dirB = await mkdtemp(join(tmpdir(), "ren-con-b-"));
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  let deviceA;
  let deviceB;
  t.after(async () => {
    deviceA?.close();
    deviceB?.close();
    if (old === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = old;
    await rm(dirA, { recursive: true, force: true });
    await rm(dirB, { recursive: true, force: true });
  });

  await exerciseRowPreview(
    t,
    async ({ memberId, workspaceId, serverOrigin, sessionCookie }) => {
      process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dirA;
      deviceA = new Runtime();
      await deviceA.parent({
        type: "bind",
        accountId: memberId,
        workspaceId,
        serverOrigin,
        sessionCookie,
      });
    },
    async (fixture) => {
      const { a, b, db, invoke, rdb, projectId, channelId, branch, transport } =
        fixture;
      for (const who of [a, b]) {
        await db
          .insert(projectMembers)
          .values({ projectId, userId: who.id, role: "member" })
          .onConflictDoNothing();
        await db
          .insert(repositoryGrants)
          .values({
            projectId,
            memberId: who.id,
            state: "granted",
            login: who === a ? "author" : "reviewer",
          })
          .onConflictDoNothing();
        await db
          .insert(channelMembers)
          .values({ channelId, userId: who.id })
          .onConflictDoNothing();
      }
      await db
        .update(projectIssues)
        .set({ branch: "flow-1" })
        .where(eq(projectIssues.threadId, branch));

      const bCookie = b.state.headers.get("cookie");
      process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dirB;
      deviceB = new Runtime();
      await deviceB.parent({
        type: "bind",
        accountId: b.id,
        workspaceId: rdb,
        serverOrigin: transport.origin,
        sessionCookie: bCookie,
      });

      const makeDevice = (who, dev, targetBranch = branch) => {
        const scope = {
          rdb,
          branch: targetBranch,
          expectedWorkspaceId: rdb,
          expectedMemberId: who.id,
        };
        const snapshot = () => dev.command("local.data.getChanges", scope);
        const record = async (changes) =>
          dev.command("local.data.record", {
            ...scope,
            requestId: postId(),
            baseHash: (await snapshot()).hash,
            changes,
          });
        const upload = async (
          destination = "create_pull_request",
          extra = {},
        ) => {
          const s = await snapshot();
          return dev.command("local.data.upload", {
            ...scope,
            baseHash: s.hash,
            targetIds: [...new Set(s.changes.map((c) => c.targetId))],
            destination,
            ...extra,
          });
        };
        return {
          scope,
          snapshot,
          record,
          upload,
          local: async () => (await snapshot()).changes,
        };
      };

      const track = async (schema, table) => {
        const [row] =
          await db.$client`select to_regclass(${`${schema}.${table}`})::oid::int8::float8 as oid`;
        await db.transaction((tx) =>
          prepareOriginalRowTracking(
            tx,
            { workspaceId: rdb, rdbId: rdb, memberId: a.id },
            { schema, table, relationOid: row.oid },
          ),
        );
        return row.oid;
      };

      await run({
        ...fixture,
        devA: makeDevice(a, deviceA),
        devB: makeDevice(b, deviceB),
        origA: makeDevice(a, deviceA, "original"),
        track,
        approve: (pullRequestId, version = 1, who = b) =>
          invoke(who, "thread.create", {
            id: postId(),
            parentThreadId: pullRequestId,
            body: "Approved",
            review: { data_version: version, verdict: "approve" },
          }),
        historyCount: async () =>
          (await invoke(b, "dataHistory.list", { rdb })).items.length,
      });
    },
    true,
  );
}

test("S1: combined PR with pre/post-rename rows, PK+column rename, column drop, constrained addColumn + index drop, and createdTable agrees across Diff/checkData/merge/History", async (t) => {
  await withTwoDevices(t, async (ctx) => {
    const { a, b, db, invoke, rdb, branch, devA, track, approve } = ctx;
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.s1_customers (id int primary key, cname text not null)`;
      await tx`insert into public.s1_customers values (10, 'Acme'), (20, 'Beta')`;
      await tx`create table public.s1_orders (id int primary key, label text not null, customer_id int references public.s1_customers(id))`;
      await tx`insert into public.s1_orders values (1, 'pre', 10), (2, 'post', 10), (3, 'del', 10), (4, 'sql', 10)`;
      await tx`create table public.s1_items (id int primary key, label text not null)`;
      await tx`create index s1_items_label_idx on public.s1_items (label)`;
      await tx`insert into public.s1_items values (1, 'item1'), (2, 'item2')`;
      await tx`create table public.s1_col_ren (id int primary key, name text not null)`;
      await tx`insert into public.s1_col_ren values (1, 'Ada'), (2, 'Sql')`;
      await tx`create table public.s1_col_drop (id int primary key, name text not null, legacy text)`;
      await tx`insert into public.s1_col_drop values (1, 'Keep', 'old'), (2, 'DropMe', 'bye')`;
    });

    const ordersOid = await track("public", "s1_orders");
    const itemsOid = await track("public", "s1_items");
    const colRenOid = await track("public", "s1_col_ren");
    const colDropOid = await track("public", "s1_col_drop");

    // 0. Device-created new table (createdTable path preserved alongside renamed/constrained tables!)
    {
      await devA.record(
        (
          await invoke(a, "table.create", {
            rdb,
            branch,
            schema: "public",
            table: "s1_fresh",
            columns: [
              {
                name: "id",
                type: "integer",
                primaryKey: true,
                nullable: false,
              },
              { name: "title", type: "text", nullable: false },
            ],
            local_changes: await devA.local(),
          })
        ).changes,
      );
      const created = (await devA.local()).find(
        (c) => c.op === "structure" && c.tableName === "s1_fresh",
      );
      await devA.record(
        (
          await invoke(a, "row.insert", {
            rdb,
            branch,
            schema: "public",
            table: "s1_fresh",
            createdTable: {
              id: created.id,
              version: created.version,
              targetId: created.targetId,
            },
            values: { id: "1", title: "CreatedRow" },
            local_changes: await devA.local(),
          })
        ).changes,
      );
    }

    // 1. s1_orders: edit row 1 BEFORE rename -> rename table -> edit row 2, delete row 3, SQL UPDATE row 4, insert row 5 AFTER rename
    {
      const pageBefore = await invoke(a, "table.rows", {
        rdb,
        branch,
        schema: "public",
        table: "s1_orders",
        sort: { column: "id", direction: "asc" },
        local_changes: await devA.local(),
        includeEditSource: true,
      });
      const b1 = await invoke(a, "row.beginEdit", {
        rdb,
        branch,
        schema: "public",
        table: "s1_orders",
        relationOid: ordersOid,
        row_key: pageBefore.rows[0].rowKey,
        editStamp: pageBefore.rows[0].editStamp,
        local_changes: await devA.local(),
      });
      await devA.record(
        (
          await invoke(a, "row.update", {
            rdb,
            branch,
            schema: "public",
            table: "s1_orders",
            relationOid: ordersOid,
            row_key: pageBefore.rows[0].rowKey,
            originalRowId: b1.originalRowId,
            before: b1.before,
            values: { label: "pre-edited" },
            local_changes: await devA.local(),
          })
        ).changes,
      );
      await devA.record(
        (
          await invoke(a, "table.rename", {
            rdb,
            branch,
            schema: "public",
            table: "s1_orders",
            newName: "s1_orders_v2",
            includeTargetId: true,
            local_changes: await devA.local(),
          })
        ).changes,
      );
      const pageAfter = await invoke(a, "table.rows", {
        rdb,
        branch,
        schema: "public",
        table: "s1_orders_v2",
        sort: { column: "id", direction: "asc" },
        local_changes: await devA.local(),
        includeEditSource: true,
      });
      const b2 = await invoke(a, "row.beginEdit", {
        rdb,
        branch,
        schema: "public",
        table: "s1_orders_v2",
        relationOid: ordersOid,
        row_key: pageAfter.rows[1].rowKey,
        editStamp: pageAfter.rows[1].editStamp,
        local_changes: await devA.local(),
      });
      await devA.record(
        (
          await invoke(a, "row.update", {
            rdb,
            branch,
            schema: "public",
            table: "s1_orders_v2",
            relationOid: ordersOid,
            row_key: pageAfter.rows[1].rowKey,
            originalRowId: b2.originalRowId,
            before: b2.before,
            values: { label: "post-edited", customer_id: "20" },
            local_changes: await devA.local(),
          })
        ).changes,
      );
      const pageAfterRow2 = await invoke(a, "table.rows", {
        rdb,
        branch,
        schema: "public",
        table: "s1_orders_v2",
        sort: { column: "id", direction: "asc" },
        local_changes: await devA.local(),
        includeEditSource: true,
      });
      const b3 = await invoke(a, "row.beginEdit", {
        rdb,
        branch,
        schema: "public",
        table: "s1_orders_v2",
        relationOid: ordersOid,
        row_key: pageAfterRow2.rows[2].rowKey,
        editStamp: pageAfterRow2.rows[2].editStamp,
        local_changes: await devA.local(),
      });
      await devA.record(
        (
          await invoke(a, "row.delete", {
            rdb,
            branch,
            schema: "public",
            table: "s1_orders_v2",
            relationOid: ordersOid,
            row_key: pageAfter.rows[2].rowKey,
            originalRowId: b3.originalRowId,
            before: b3.before,
            local_changes: await devA.local(),
          })
        ).changes,
      );
      await devA.record(
        (
          await invoke(a, "data.execute", {
            rdb,
            branch,
            query_id: postId(),
            sql: "update public.s1_orders_v2 set label='sql-edited', customer_id=20 where id=4",
            local_changes: await devA.local(),
          })
        ).changes,
      );
      await devA.record(
        (
          await invoke(a, "row.insert", {
            rdb,
            branch,
            schema: "public",
            table: "s1_orders_v2",
            values: { id: "5", label: "inserted", customer_id: "20" },
            local_changes: await devA.local(),
          })
        ).changes,
      );
    }

    // 2. s1_items: index.drop + constrained addColumn (NN+DEF, UNIQUE, user FK, product FK) + UI edit + SQL UPDATE
    {
      await devA.record(
        (
          await invoke(a, "index.drop", {
            rdb,
            branch,
            schema: "public",
            table: "s1_items",
            index: "s1_items_label_idx",
            local_changes: await devA.local(),
          })
        ).changes,
      );
      for (const addColumn of [
        {
          name: "status",
          type: "text",
          nullable: false,
          defaultValue: "'new'",
        },
        { name: "sku", type: "text", nullable: true, unique: true },
        {
          name: "customer_id",
          type: "integer",
          nullable: true,
          references: {
            schema: "public",
            table: "s1_customers",
            column: "id",
            onDelete: "RESTRICT",
          },
        },
        {
          name: "owner_id",
          type: "text",
          nullable: true,
          references: {
            schema: "work_system",
            table: "members",
            column: "id",
            onDelete: "SET NULL",
          },
        },
      ]) {
        await devA.record(
          (
            await invoke(a, "table.alter", {
              rdb,
              branch,
              schema: "public",
              table: "s1_items",
              addColumn,
              includeTargetId: true,
              local_changes: await devA.local(),
            })
          ).changes,
        );
      }
      const itemsPage = await invoke(a, "table.rows", {
        rdb,
        branch,
        schema: "public",
        table: "s1_items",
        sort: { column: "id", direction: "asc" },
        local_changes: await devA.local(),
        includeEditSource: true,
      });
      const b1 = await invoke(a, "row.beginEdit", {
        rdb,
        branch,
        schema: "public",
        table: "s1_items",
        relationOid: itemsOid,
        row_key: itemsPage.rows[0].rowKey,
        editStamp: itemsPage.rows[0].editStamp,
        local_changes: await devA.local(),
      });
      assert.equal(b1.before.status.text, "new");
      await devA.record(
        (
          await invoke(a, "row.update", {
            rdb,
            branch,
            schema: "public",
            table: "s1_items",
            relationOid: itemsOid,
            row_key: itemsPage.rows[0].rowKey,
            originalRowId: b1.originalRowId,
            before: b1.before,
            values: {
              status: "shipped",
              sku: "SKU-1",
              customer_id: "10",
              owner_id: a.id,
            },
            local_changes: await devA.local(),
          })
        ).changes,
      );
      await devA.record(
        (
          await invoke(a, "data.execute", {
            rdb,
            branch,
            query_id: postId(),
            sql: `update public.s1_items set status='packed', sku='SKU-2', customer_id=20, owner_id='${b.id}' where id=2`,
            local_changes: await devA.local(),
          })
        ).changes,
      );
    }

    // 3. s1_col_ren: PK rename + non-PK column rename + existing row edit + SQL UPDATE
    {
      await devA.record(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch,
            schema: "public",
            table: "s1_col_ren",
            column: "id",
            newName: "item_id",
            includeTargetId: true,
            local_changes: await devA.local(),
          })
        ).changes,
      );
      await devA.record(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch,
            schema: "public",
            table: "s1_col_ren",
            column: "name",
            newName: "full_name",
            includeTargetId: true,
            local_changes: await devA.local(),
          })
        ).changes,
      );
      const p = await invoke(a, "table.rows", {
        rdb,
        branch,
        schema: "public",
        table: "s1_col_ren",
        sort: { column: "item_id", direction: "asc" },
        local_changes: await devA.local(),
        includeEditSource: true,
      });
      const b1 = await invoke(a, "row.beginEdit", {
        rdb,
        branch,
        schema: "public",
        table: "s1_col_ren",
        relationOid: colRenOid,
        row_key: p.rows[0].rowKey,
        editStamp: p.rows[0].editStamp,
        local_changes: await devA.local(),
      });
      await devA.record(
        (
          await invoke(a, "row.update", {
            rdb,
            branch,
            schema: "public",
            table: "s1_col_ren",
            relationOid: colRenOid,
            row_key: p.rows[0].rowKey,
            originalRowId: b1.originalRowId,
            before: b1.before,
            values: { full_name: "Ada-v2" },
            local_changes: await devA.local(),
          })
        ).changes,
      );
      await devA.record(
        (
          await invoke(a, "data.execute", {
            rdb,
            branch,
            query_id: postId(),
            sql: "update public.s1_col_ren set full_name='Sql-v2' where item_id=2",
            local_changes: await devA.local(),
          })
        ).changes,
      );
    }

    // 4. s1_col_drop: dropColumn + existing row edit + delete
    {
      await devA.record(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch,
            schema: "public",
            table: "s1_col_drop",
            dropColumn: "legacy",
            includeTargetId: true,
            local_changes: await devA.local(),
          })
        ).changes,
      );
      const p = await invoke(a, "table.rows", {
        rdb,
        branch,
        schema: "public",
        table: "s1_col_drop",
        sort: { column: "id", direction: "asc" },
        local_changes: await devA.local(),
        includeEditSource: true,
      });
      const b1 = await invoke(a, "row.beginEdit", {
        rdb,
        branch,
        schema: "public",
        table: "s1_col_drop",
        relationOid: colDropOid,
        row_key: p.rows[0].rowKey,
        editStamp: p.rows[0].editStamp,
        local_changes: await devA.local(),
      });
      await devA.record(
        (
          await invoke(a, "row.update", {
            rdb,
            branch,
            schema: "public",
            table: "s1_col_drop",
            relationOid: colDropOid,
            row_key: p.rows[0].rowKey,
            originalRowId: b1.originalRowId,
            before: b1.before,
            values: { name: "Keep-v2" },
            local_changes: await devA.local(),
          })
        ).changes,
      );
      const p2 = await invoke(a, "table.rows", {
        rdb,
        branch,
        schema: "public",
        table: "s1_col_drop",
        sort: { column: "id", direction: "asc" },
        local_changes: await devA.local(),
        includeEditSource: true,
      });
      const b2 = await invoke(a, "row.beginEdit", {
        rdb,
        branch,
        schema: "public",
        table: "s1_col_drop",
        relationOid: colDropOid,
        row_key: p2.rows[1].rowKey,
        editStamp: p2.rows[1].editStamp,
        local_changes: await devA.local(),
      });
      await devA.record(
        (
          await invoke(a, "row.delete", {
            rdb,
            branch,
            schema: "public",
            table: "s1_col_drop",
            relationOid: colDropOid,
            row_key: p2.rows[1].rowKey,
            originalRowId: b2.originalRowId,
            before: b2.before,
            local_changes: await devA.local(),
          })
        ).changes,
      );
    }

    const histBefore = await ctx.historyCount();
    const pr = await devA.upload("create_pull_request", {
      body: "S1 combined PR",
      draft: false,
    });

    // Check dataDiff.get on EVERY table (0 conflicts)
    for (const table of [
      "s1_orders",
      "s1_orders_v2",
      "s1_items",
      "s1_col_ren",
      "s1_col_drop",
      "s1_fresh",
    ]) {
      const diff = await invoke(b, "dataDiff.get", {
        pullRequestId: pr.requestId,
        rdb,
        schema: "public",
        table,
        includeConflicts: true,
        includeRenames: true,
        includeColumnAdds: true,
        includeTableIndexes: true,
        includeColumnDrops: true,
        includeTableCreates: true,
        includeCreatedTableRefs: true,
      });
      assert.deepEqual(
        diff.conflicts,
        [],
        `expected 0 conflicts in dataDiff.get for ${table}`,
      );
    }

    // Check pullRequest.checkData (0 conflicts on all 5 targets)
    const checked = await invoke(b, "pullRequest.checkData", {
      pullRequestId: pr.requestId,
    });
    assert.notEqual(checked.mergeBlock?.code, "conflicts");
    const dbSummary = checked.databases.find((d) => d.access === "visible");
    assert.equal(dbSummary.targets.length, 5);
    for (const target of dbSummary.targets) {
      assert.equal(
        target.conflictCount,
        0,
        `expected 0 conflicts in checkData for ${target.name}`,
      );
    }

    // Approve & merge as Member B
    await approve(pr.requestId, pr.dataVersion, b);
    const preMerge = await invoke(b, "pullRequest.getDataChanges", {
      pullRequestId: pr.requestId,
      includeReviewState: true,
      includeConflicts: true,
    });
    assert.equal(preMerge.mergeBlock, null);
    assert.equal(preMerge.reviewState.mergeAllowed, true);

    const merged = await invoke(b, "pullRequest.merge", {
      pullRequestId: pr.requestId,
      expectedDataVersion: pr.dataVersion,
    });
    assert.equal(merged.state, "merged");

    // Verify original PG state across all 5 tables + History
    assert.deepEqual(
      (
        await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "s1_orders_v2",
          sort: { column: "id", direction: "asc" },
        })
      ).rows.map((r) => r.values),
      [
        { id: "1", label: "pre-edited", customer_id: "10" },
        { id: "2", label: "post-edited", customer_id: "20" },
        { id: "4", label: "sql-edited", customer_id: "20" },
        { id: "5", label: "inserted", customer_id: "20" },
      ],
    );
    assert.deepEqual(
      (
        await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "s1_items",
          sort: { column: "id", direction: "asc" },
        })
      ).rows.map((r) => r.values),
      [
        {
          id: "1",
          label: "item1",
          status: "shipped",
          sku: "SKU-1",
          customer_id: "10",
          owner_id: a.id,
        },
        {
          id: "2",
          label: "item2",
          status: "packed",
          sku: "SKU-2",
          customer_id: "20",
          owner_id: b.id,
        },
      ],
    );
    assert.deepEqual(
      (
        await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "s1_col_ren",
          sort: { column: "item_id", direction: "asc" },
        })
      ).rows.map((r) => r.values),
      [
        { item_id: "1", full_name: "Ada-v2" },
        { item_id: "2", full_name: "Sql-v2" },
      ],
    );
    assert.deepEqual(
      (
        await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "s1_col_drop",
          sort: { column: "id", direction: "asc" },
        })
      ).rows.map((r) => r.values),
      [{ id: "1", name: "Keep-v2" }],
    );
    assert.deepEqual(
      (
        await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "s1_fresh",
          sort: { column: "id", direction: "asc" },
        })
      ).rows.map((r) => r.values),
      [{ id: "1", title: "CreatedRow" }],
    );

    const histAfter = await invoke(b, "dataHistory.list", { rdb });
    assert.equal(histAfter.items.length, histBefore + 1);
    assert.equal(histAfter.items[0].pullRequest?.id, pr.requestId);
  });
});

test("S2: same table concurrent table/column rename or drop (B PR v1) + constrained addColumn (A device) enforces FK/UNIQUE/readOnly on writes and agrees on Diff/checkData/merge 409 with 0 partial apply", async (t) => {
  const variants = [
    {
      id: "table-rename",
      table: "s2_tbl",
      branchTable: "s2_tbl_v2",
      bStage: (ctx) =>
        ctx.invoke(ctx.b, "table.rename", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          schema: "public",
          table: "s2_tbl",
          newName: "s2_tbl_v2",
          local_changes: [],
        }),
      editCol: "title",
      insertBase: { id: "3", title: "Three", legacy: "x" },
    },
    {
      id: "column-rename",
      table: "s2_col",
      branchTable: "s2_col",
      bStage: (ctx) =>
        ctx.invoke(ctx.b, "table.alter", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          schema: "public",
          table: "s2_col",
          column: "title",
          newName: "label",
          local_changes: [],
        }),
      editCol: "label",
      insertBase: { id: "3", label: "Three", legacy: "x" },
    },
    {
      id: "column-drop",
      table: "s2_drop",
      branchTable: "s2_drop",
      bStage: (ctx) =>
        ctx.invoke(ctx.b, "table.alter", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          schema: "public",
          table: "s2_drop",
          dropColumn: "legacy",
          local_changes: [],
        }),
      editCol: "title",
      insertBase: { id: "3", title: "Three" },
    },
  ];

  for (const v of variants) {
    await t.test(v.id, async (st) => {
      await withTwoDevices(st, async (ctx) => {
        const { a, b, db, invoke, rdb, branch, devA, devB, track, approve } =
          ctx;
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`create table public.s2_parents (id int primary key)`;
          await tx`insert into public.s2_parents values (10), (20)`;
          await tx.unsafe(
            `create table public.${v.table} (id int primary key, title text not null, legacy text)`,
          );
          await tx.unsafe(
            `insert into public.${v.table} values (1, 'One', 'l1'), (2, 'Two', 'l2')`,
          );
        });
        const oid = await track("public", v.table);

        // Member A records constrained addColumns on original table while PR is empty
        for (const addColumn of [
          {
            name: "status",
            type: "text",
            nullable: false,
            defaultValue: "'new'",
          },
          { name: "code", type: "text", nullable: true, unique: true },
          {
            name: "parent_id",
            type: "integer",
            nullable: true,
            references: {
              schema: "public",
              table: "s2_parents",
              column: "id",
              onDelete: "RESTRICT",
            },
          },
          {
            name: "owner_id",
            type: "text",
            nullable: true,
            references: {
              schema: "work_system",
              table: "members",
              column: "id",
              onDelete: "SET NULL",
            },
          },
        ]) {
          await devA.record(
            (
              await invoke(a, "table.alter", {
                rdb,
                branch,
                schema: "public",
                table: v.table,
                addColumn,
                includeTargetId: true,
                local_changes: await devA.local(),
              })
            ).changes,
          );
        }

        // Member B records table/column rename or drop and uploads PR v1
        await devB.record((await v.bStage(ctx)).changes);
        const pr = await devB.upload("create_pull_request", {
          body: `S2 ${v.id}`,
          draft: false,
        });

        // Member A reads combined branch (PR v1 + Device A constrained adds)
        const page = await invoke(a, "table.rows", {
          rdb,
          branch,
          schema: "public",
          table: v.branchTable,
          sort: { column: "id", direction: "asc" },
          local_changes: await devA.local(),
          includeEditSource: true,
        });
        assert.equal(page.rows.length, 2);
        assert.equal(page.rows[0].values.status, "new");

        // FK / UNIQUE / readOnly MUST be enforced on combined branch writes!
        await assert.rejects(
          invoke(a, "row.insert", {
            rdb,
            branch,
            schema: "public",
            table: v.branchTable,
            values: { ...v.insertBase, parent_id: "999" },
            local_changes: await devA.local(),
          }),
          (err) =>
            err.code === "sql_error" && err.details?.sqlstate === "23503",
        );
        await assert.rejects(
          invoke(a, "row.insert", {
            rdb,
            branch,
            schema: "public",
            table: v.branchTable,
            values: {
              ...v.insertBase,
              owner_id: "00000000-0000-7000-8000-000000000000",
            },
            local_changes: await devA.local(),
          }),
          (err) =>
            err.code === "sql_error" && err.details?.sqlstate === "23503",
        );
        await assert.rejects(
          invoke(a, "data.execute", {
            rdb,
            branch,
            query_id: postId(),
            sql: `update public.${v.branchTable} set parent_id = id where id = 2`,
            local_changes: await devA.local(),
          }),
          { code: "invalid_input" },
        );
        await assert.rejects(
          invoke(a, "data.execute", {
            rdb,
            branch,
            query_id: postId(),
            sql: `update public.${v.branchTable} set parent_id = 999 where id = 2`,
            local_changes: await devA.local(),
          }),
          (err) =>
            err.code === "sql_error" && err.details?.sqlstate === "23503",
        );

        // Positive writes on combined branch: UI row.update, SQL UPDATE, row.insert
        const b1 = await invoke(a, "row.beginEdit", {
          rdb,
          branch,
          schema: "public",
          table: v.branchTable,
          relationOid: oid,
          row_key: page.rows[0].rowKey,
          editStamp: page.rows[0].editStamp,
          local_changes: await devA.local(),
        });
        assert.equal(b1.before.status.text, "new");
        await devA.record(
          (
            await invoke(a, "row.update", {
              rdb,
              branch,
              schema: "public",
              table: v.branchTable,
              relationOid: oid,
              row_key: page.rows[0].rowKey,
              originalRowId: b1.originalRowId,
              before: b1.before,
              values: {
                [v.editCol]: "One-edited",
                status: "ready",
                code: "U1",
                parent_id: "10",
                owner_id: a.id,
              },
              local_changes: await devA.local(),
            })
          ).changes,
        );
        // Duplicate UNIQUE on row 2 must be rejected!
        await assert.rejects(
          invoke(a, "data.execute", {
            rdb,
            branch,
            query_id: postId(),
            sql: `update public.${v.branchTable} set code='U1' where id=2`,
            local_changes: await devA.local(),
          }),
          (err) =>
            err.code === "sql_error" && err.details?.sqlstate === "23505",
        );
        await devA.record(
          (
            await invoke(a, "data.execute", {
              rdb,
              branch,
              query_id: postId(),
              sql: `update public.${v.branchTable} set ${v.editCol}='Two-sql', status='done', code='U2', parent_id=20, owner_id='${b.id}' where id=2`,
              local_changes: await devA.local(),
            })
          ).changes,
        );
        await devA.record(
          (
            await invoke(a, "row.insert", {
              rdb,
              branch,
              schema: "public",
              table: v.branchTable,
              values: {
                ...v.insertBase,
                status: "fresh",
                code: "U3",
                parent_id: "10",
                owner_id: a.id,
              },
              local_changes: await devA.local(),
            })
          ).changes,
        );

        // Upload Member A's constrained adds + row edits to PR v2
        const v2 = await devA.upload("add_to_pull_request", {
          pullRequestId: pr.requestId,
          expectedDataVersion: pr.dataVersion,
        });
        assert.equal(v2.dataVersion, 2);

        // Diff on intact original: 0 row conflicts (added FK/UNIQUE/rename/drop all replay cleanly!)
        const diffOk = await invoke(b, "dataDiff.get", {
          pullRequestId: pr.requestId,
          rdb,
          schema: "public",
          table: v.branchTable,
          includeConflicts: true,
          includeRenames: true,
          includeColumnAdds: true,
          includeColumnDrops: true,
        });
        assert.deepEqual(diffOk.conflicts, []);

        // P-283 a1~a6 combined hub: table-rename, column-rename, and column-drop
        // + constrained addColumn are all clean on an intact original.
        const checkBefore = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pr.requestId,
        });
        assert.deepEqual(checkBefore.mergeBlock, { code: "review_required" });
        const visible = checkBefore.databases.find(
          (d) => d.access === "visible",
        );
        for (const target of visible.targets)
          assert.equal(target.conflictCount, 0);

        // Delete parent 20 in original -> dataDiff.get MUST catch FK constraint conflict on row 2!
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`delete from public.s2_parents where id=20`;
        });
        const diffFk = await invoke(b, "dataDiff.get", {
          pullRequestId: pr.requestId,
          rdb,
          schema: "public",
          table: v.branchTable,
          includeConflicts: true,
          includeRenames: true,
          includeColumnAdds: true,
          includeColumnDrops: true,
        });
        assert.equal(diffFk.conflicts.length, 1);
        assert.equal(diffFk.conflicts[0].kind, "constraint");
        const checkAfterDelete = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pr.requestId,
        });
        assert.equal(checkAfterDelete.mergeBlock?.code, "conflicts");

        // Merge MUST reject with 409 not_mergeable and 0 partial apply!
        const histBefore = await ctx.historyCount();
        await approve(pr.requestId, v2.dataVersion, a);
        await assert.rejects(
          invoke(b, "pullRequest.merge", {
            pullRequestId: pr.requestId,
            expectedDataVersion: v2.dataVersion,
          }),
          { code: "not_mergeable", status: 409 },
        );
        assert.equal(await ctx.historyCount(), histBefore);
        const origRows = await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: v.table,
          sort: { column: "id", direction: "asc" },
        });
        assert.deepEqual(
          origRows.rows.map((r) => r.values),
          [
            { id: "1", title: "One", legacy: "l1" },
            { id: "2", title: "Two", legacy: "l2" },
          ],
        );

        // Restore parent 20 -> real constraint resolved, PR merges cleanly!
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`insert into public.s2_parents values (20)`;
        });
        const checkRestored = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pr.requestId,
        });
        assert.equal(checkRestored.mergeBlock, null);
        const merged = await invoke(b, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: v2.dataVersion,
        });
        assert.equal(merged.state, "merged");
        assert.equal(await ctx.historyCount(), histBefore + 1);
        const mergedRows = await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: v.branchTable,
          sort: { column: "id", direction: "asc" },
        });
        const legacyField = (val) =>
          v.id === "column-drop" ? {} : { legacy: val };
        assert.deepEqual(
          mergedRows.rows.map((r) => r.values),
          [
            {
              id: "1",
              [v.editCol]: "One-edited",
              ...legacyField("l1"),
              status: "ready",
              code: "U1",
              parent_id: "10",
              owner_id: a.id,
            },
            {
              id: "2",
              [v.editCol]: "Two-sql",
              ...legacyField("l2"),
              status: "done",
              code: "U2",
              parent_id: "20",
              owner_id: b.id,
            },
            {
              id: "3",
              [v.editCol]: "Three",
              ...legacyField("x"),
              status: "fresh",
              code: "U3",
              parent_id: "10",
              owner_id: a.id,
            },
          ],
        );
      });
    });
  }
});

test("S3: a13 order (B PR v1 constrained addColumn + A device table.rename + row edit) blocks real FK violation with 0 partial apply and merges cleanly when intact", async (t) => {
  await withTwoDevices(t, async (ctx) => {
    const { a, b, db, invoke, rdb, branch, devA, devB, track, approve } = ctx;
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.s3_parents (id int primary key)`;
      await tx`insert into public.s3_parents values (10)`;
      await tx`create table public.s3_rev (id int primary key, title text not null)`;
      await tx`insert into public.s3_rev values (1, 'One')`;
    });
    const oid = await track("public", "s3_rev");

    await devA.record(
      (
        await invoke(a, "table.rename", {
          rdb,
          branch,
          schema: "public",
          table: "s3_rev",
          newName: "s3_rev_v2",
          local_changes: [],
        })
      ).changes,
    );
    await devB.record(
      (
        await invoke(b, "table.alter", {
          rdb,
          branch,
          schema: "public",
          table: "s3_rev",
          addColumn: {
            name: "parent_id",
            type: "integer",
            nullable: true,
            references: {
              schema: "public",
              table: "s3_parents",
              column: "id",
              onDelete: "RESTRICT",
            },
          },
          local_changes: [],
        })
      ).changes,
    );
    const pr = await devB.upload("create_pull_request", {
      body: "S3 a13",
      draft: false,
    });

    const page = await invoke(a, "table.rows", {
      rdb,
      branch,
      schema: "public",
      table: "s3_rev_v2",
      local_changes: await devA.local(),
      includeEditSource: true,
    });
    const b1 = await invoke(a, "row.beginEdit", {
      rdb,
      branch,
      schema: "public",
      table: "s3_rev_v2",
      relationOid: oid,
      row_key: page.rows[0].rowKey,
      editStamp: page.rows[0].editStamp,
      local_changes: await devA.local(),
    });
    await devA.record(
      (
        await invoke(a, "row.update", {
          rdb,
          branch,
          schema: "public",
          table: "s3_rev_v2",
          relationOid: oid,
          row_key: page.rows[0].rowKey,
          originalRowId: b1.originalRowId,
          before: b1.before,
          values: { title: "One-v2", parent_id: "10" },
          local_changes: await devA.local(),
        })
      ).changes,
    );
    const v2 = await devA.upload("add_to_pull_request", {
      pullRequestId: pr.requestId,
      expectedDataVersion: pr.dataVersion,
    });

    // Intact original: P-283 a5 allows addColumn -> table.rename with 0 conflicts.
    const checkedClean = await invoke(b, "pullRequest.checkData", {
      pullRequestId: pr.requestId,
    });
    assert.deepEqual(checkedClean.mergeBlock, { code: "review_required" });
    for (const target of checkedClean.databases.find(
      (d) => d.access === "visible",
    ).targets)
      assert.equal(target.conflictCount, 0);

    // Delete parent 10 -> real FK constraint violation blocks checkData and merge with 0 partial apply!
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`delete from public.s3_parents where id=10`;
    });
    const checkedBroken = await invoke(b, "pullRequest.checkData", {
      pullRequestId: pr.requestId,
    });
    assert.equal(checkedBroken.mergeBlock?.code, "conflicts");
    const histBefore = await ctx.historyCount();
    await approve(pr.requestId, v2.dataVersion, a);
    await assert.rejects(
      invoke(b, "pullRequest.merge", {
        pullRequestId: pr.requestId,
        expectedDataVersion: v2.dataVersion,
      }),
      { code: "not_mergeable", status: 409 },
    );
    assert.equal(await ctx.historyCount(), histBefore);
    const origRows = await invoke(b, "table.rows", {
      rdb,
      schema: "public",
      table: "s3_rev",
    });
    assert.deepEqual(
      origRows.rows.map((r) => r.values),
      [{ id: "1", title: "One" }],
    );

    // Restore parent 10 -> merges cleanly and lands renamed table + FK column + edited row!
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`insert into public.s3_parents values (10)`;
    });
    const checkedReady = await invoke(b, "pullRequest.checkData", {
      pullRequestId: pr.requestId,
    });
    assert.equal(checkedReady.mergeBlock, null);
    const merged = await invoke(b, "pullRequest.merge", {
      pullRequestId: pr.requestId,
      expectedDataVersion: v2.dataVersion,
    });
    assert.equal(merged.state, "merged");
    assert.equal(await ctx.historyCount(), histBefore + 1);
    const finalRows = await invoke(b, "table.rows", {
      rdb,
      schema: "public",
      table: "s3_rev_v2",
    });
    assert.deepEqual(
      finalRows.rows.map((r) => r.values),
      [{ id: "1", title: "One-v2", parent_id: "10" }],
    );
  });
});

test("S4: real conflicts on renamed/reshaped tables agree across Diff, checkData, resolve/rebase, merge 409 (0 partial apply), OID isolation, and Original getApplyConflict", async (t) => {
  await t.test(
    "S4-1: update_update rebase with branch column name merges cleanly, and column-drop delete_update classifies cleanly",
    async (st) => {
      await withTwoDevices(st, async (ctx) => {
        const { a, b, db, invoke, rdb, branch, devA, track, approve } = ctx;
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`create table public.s4_ren (id int primary key, name text not null)`;
          await tx`insert into public.s4_ren values (1, 'Ada')`;
        });
        const renOid = await track("public", "s4_ren");

        await devA.record(
          (
            await invoke(a, "table.rename", {
              rdb,
              branch,
              schema: "public",
              table: "s4_ren",
              newName: "s4_ren_v2",
              includeTargetId: true,
              local_changes: await devA.local(),
            })
          ).changes,
        );
        await devA.record(
          (
            await invoke(a, "table.alter", {
              rdb,
              branch,
              schema: "public",
              table: "s4_ren_v2",
              column: "name",
              newName: "full_name",
              includeTargetId: true,
              local_changes: await devA.local(),
            })
          ).changes,
        );
        const renPage = await invoke(a, "table.rows", {
          rdb,
          branch,
          schema: "public",
          table: "s4_ren_v2",
          local_changes: await devA.local(),
          includeEditSource: true,
        });
        const bRen = await invoke(a, "row.beginEdit", {
          rdb,
          branch,
          schema: "public",
          table: "s4_ren_v2",
          relationOid: renOid,
          row_key: renPage.rows[0].rowKey,
          editStamp: renPage.rows[0].editStamp,
          local_changes: await devA.local(),
        });
        await devA.record(
          (
            await invoke(a, "row.update", {
              rdb,
              branch,
              schema: "public",
              table: "s4_ren_v2",
              relationOid: renOid,
              row_key: renPage.rows[0].rowKey,
              originalRowId: bRen.originalRowId,
              before: bRen.before,
              values: { full_name: "Ada-pr" },
              local_changes: await devA.local(),
            })
          ).changes,
        );

        const pr = await devA.upload("create_pull_request", {
          body: "S4-1 conflict rebase",
          draft: false,
        });
        await approve(pr.requestId, pr.dataVersion, b);

        // Concurrently mutate original row in s4_ren!
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`update public.s4_ren set name='Ada-orig' where id=1`;
        });

        const diffRen = await invoke(b, "dataDiff.get", {
          pullRequestId: pr.requestId,
          rdb,
          schema: "public",
          table: "s4_ren_v2",
          includeConflicts: true,
          includeRenames: true,
        });
        assert.equal(diffRen.conflicts.length, 1);
        assert.equal(diffRen.conflicts[0].kind, "update_update");
        assert.ok(diffRen.conflicts[0].choices.includes("keep_pull_request"));
        assert.equal(diffRen.conflicts[0].columns[0].name, "full_name");
        assert.equal(diffRen.conflicts[0].columns[0].current.text, "Ada-orig");

        const checked = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pr.requestId,
        });
        assert.equal(checked.mergeBlock?.code, "conflicts");

        const histBefore = await ctx.historyCount();
        await assert.rejects(
          invoke(b, "pullRequest.merge", {
            pullRequestId: pr.requestId,
            expectedDataVersion: pr.dataVersion,
          }),
          { code: "not_mergeable", status: 409 },
        );
        assert.equal(await ctx.historyCount(), histBefore);
        // 0 partial apply: s4_ren still exists with 'Ada-orig'
        assert.deepEqual(
          (
            await invoke(b, "table.rows", {
              rdb,
              schema: "public",
              table: "s4_ren",
            })
          ).rows.map((r) => r.values),
          [{ id: "1", name: "Ada-orig" }],
        );

        // Resolve with keep_pull_request (rebases row.before.full_name), re-approve, and merge cleanly!
        const r1 = await invoke(b, "pullRequest.resolveDataConflict", {
          pullRequestId: pr.requestId,
          changeId: diffRen.conflicts[0].changeId,
          stamp: diffRen.conflicts[0].stamp,
          expectedDataVersion: pr.dataVersion,
          choice: "keep_pull_request",
        });
        assert.notEqual(r1.mergeBlock?.code, "conflicts");
        const r1Targets = r1.databases.find(
          (d) => d.access === "visible",
        ).targets;
        assert.equal(r1Targets[0].conflictCount, 0);

        await approve(pr.requestId, r1.dataVersion, b);
        const merged = await invoke(b, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: r1.dataVersion,
        });
        assert.equal(merged.state, "merged");
        assert.deepEqual(
          (
            await invoke(b, "table.rows", {
              rdb,
              schema: "public",
              table: "s4_ren_v2",
            })
          ).rows.map((r) => r.values),
          [{ id: "1", full_name: "Ada-pr" }],
        );
      });
    },
  );

  await t.test(
    "S4-1b: column-drop delete_update classifies cleanly while stale retention snapshot still blocks merge with 0 partial apply",
    async (st) => {
      await withTwoDevices(st, async (ctx) => {
        const { a, b, db, invoke, rdb, branch, devA, track, approve } = ctx;
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`create table public.s4_drop (id int primary key, name text not null, legacy text)`;
          await tx`insert into public.s4_drop values (1, 'DelTarget', 'old')`;
        });
        const dropOid = await track("public", "s4_drop");
        await devA.record(
          (
            await invoke(a, "table.alter", {
              rdb,
              branch,
              schema: "public",
              table: "s4_drop",
              dropColumn: "legacy",
              includeTargetId: true,
              local_changes: await devA.local(),
            })
          ).changes,
        );
        const dropPage = await invoke(a, "table.rows", {
          rdb,
          branch,
          schema: "public",
          table: "s4_drop",
          local_changes: await devA.local(),
          includeEditSource: true,
        });
        const bDrop = await invoke(a, "row.beginEdit", {
          rdb,
          branch,
          schema: "public",
          table: "s4_drop",
          relationOid: dropOid,
          row_key: dropPage.rows[0].rowKey,
          editStamp: dropPage.rows[0].editStamp,
          local_changes: await devA.local(),
        });
        await devA.record(
          (
            await invoke(a, "row.delete", {
              rdb,
              branch,
              schema: "public",
              table: "s4_drop",
              relationOid: dropOid,
              row_key: dropPage.rows[0].rowKey,
              originalRowId: bDrop.originalRowId,
              before: bDrop.before,
              local_changes: await devA.local(),
            })
          ).changes,
        );
        const pr = await devA.upload("create_pull_request", {
          body: "S4-1b drop delete_update",
          draft: false,
        });
        await approve(pr.requestId, pr.dataVersion, b);

        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`update public.s4_drop set name='DelTarget-orig' where id=1`;
        });

        const diffDrop = await invoke(b, "dataDiff.get", {
          pullRequestId: pr.requestId,
          rdb,
          schema: "public",
          table: "s4_drop",
          includeConflicts: true,
          includeColumnDrops: true,
        });
        assert.equal(diffDrop.conflicts.length, 1);
        assert.equal(diffDrop.conflicts[0].kind, "delete_update");
        assert.ok(diffDrop.conflicts[0].choices.includes("keep_pull_request"));

        const r1 = await invoke(b, "pullRequest.resolveDataConflict", {
          pullRequestId: pr.requestId,
          changeId: diffDrop.conflicts[0].changeId,
          stamp: diffDrop.conflicts[0].stamp,
          expectedDataVersion: pr.dataVersion,
          choice: "keep_pull_request",
        });
        // Row conflict cleared, while column.drop retention conflict (xmin changed) still blocks merge!
        assert.equal(r1.mergeBlock?.code, "conflicts");
        const diffAfter = await invoke(b, "dataDiff.get", {
          pullRequestId: pr.requestId,
          rdb,
          schema: "public",
          table: "s4_drop",
          includeConflicts: true,
          includeColumnDrops: true,
        });
        assert.deepEqual(diffAfter.conflicts, []);

        await approve(pr.requestId, r1.dataVersion, b);
        await assert.rejects(
          invoke(b, "pullRequest.merge", {
            pullRequestId: pr.requestId,
            expectedDataVersion: r1.dataVersion,
          }),
          { code: "not_mergeable", status: 409 },
        );
        assert.deepEqual(
          (
            await invoke(b, "table.rows", {
              rdb,
              schema: "public",
              table: "s4_drop",
            })
          ).rows.map((r) => r.values),
          [{ id: "1", name: "DelTarget-orig", legacy: "old" }],
        );
      });
    },
  );

  await t.test(
    "S4-2: delete-then-reinsert identical row on renamed table + PK-renamed table reports identity_unverified and blocks merge with 0 partial apply",
    async (st) => {
      await withTwoDevices(st, async (ctx) => {
        const { a, b, db, invoke, rdb, branch, devA, track, approve } = ctx;
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`create table public.s4_reins (id int primary key, name text not null)`;
          await tx`insert into public.s4_reins values (1, 'Ada')`;
        });
        const oid = await track("public", "s4_reins");
        await devA.record(
          (
            await invoke(a, "table.rename", {
              rdb,
              branch,
              schema: "public",
              table: "s4_reins",
              newName: "s4_reins_v2",
              includeTargetId: true,
              local_changes: await devA.local(),
            })
          ).changes,
        );
        await devA.record(
          (
            await invoke(a, "table.alter", {
              rdb,
              branch,
              schema: "public",
              table: "s4_reins_v2",
              column: "id",
              newName: "item_id",
              includeTargetId: true,
              local_changes: await devA.local(),
            })
          ).changes,
        );
        const p = await invoke(a, "table.rows", {
          rdb,
          branch,
          schema: "public",
          table: "s4_reins_v2",
          local_changes: await devA.local(),
          includeEditSource: true,
        });
        const b1 = await invoke(a, "row.beginEdit", {
          rdb,
          branch,
          schema: "public",
          table: "s4_reins_v2",
          relationOid: oid,
          row_key: p.rows[0].rowKey,
          editStamp: p.rows[0].editStamp,
          local_changes: await devA.local(),
        });
        await devA.record(
          (
            await invoke(a, "row.update", {
              rdb,
              branch,
              schema: "public",
              table: "s4_reins_v2",
              relationOid: oid,
              row_key: p.rows[0].rowKey,
              originalRowId: b1.originalRowId,
              before: b1.before,
              values: { name: "Ada-edited" },
              local_changes: await devA.local(),
            })
          ).changes,
        );
        const pr = await devA.upload("create_pull_request", {
          body: "S4-2 reinsert",
          draft: false,
        });
        await approve(pr.requestId, pr.dataVersion, b);

        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`delete from public.s4_reins where id=1`;
          await tx`insert into public.s4_reins values (1, 'Ada')`;
        });

        const diff = await invoke(b, "dataDiff.get", {
          pullRequestId: pr.requestId,
          rdb,
          schema: "public",
          table: "s4_reins_v2",
          includeConflicts: true,
          includeRenames: true,
        });
        assert.equal(diff.conflicts.length, 1);
        assert.equal(diff.conflicts[0].kind, "identity_unverified");

        const checked = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pr.requestId,
        });
        assert.equal(checked.mergeBlock?.code, "conflicts");

        const histBefore = await ctx.historyCount();
        await assert.rejects(
          invoke(b, "pullRequest.merge", {
            pullRequestId: pr.requestId,
            expectedDataVersion: pr.dataVersion,
          }),
          { code: "not_mergeable", status: 409 },
        );
        assert.equal(await ctx.historyCount(), histBefore);
        assert.deepEqual(
          (
            await invoke(b, "table.rows", {
              rdb,
              schema: "public",
              table: "s4_reins",
            })
          ).rows.map((r) => r.values),
          [{ id: "1", name: "Ada" }],
        );
      });
    },
  );

  await t.test(
    "S4-3: same-name replacement table (new OID) and rename-chain OID isolation (beta->gamma, alpha->beta)",
    async (st) => {
      await withTwoDevices(st, async (ctx) => {
        const { a, b, db, invoke, rdb, branch, devA, track, approve } = ctx;
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`create table public.s4_beta (id int primary key, title text not null)`;
          await tx`insert into public.s4_beta values (1, 'from_beta')`;
          await tx`create table public.s4_alpha (id int primary key, kind text not null)`;
          await tx`insert into public.s4_alpha values (10, 'from_alpha')`;
        });
        const betaOid = await track("public", "s4_beta");
        const alphaOid = await track("public", "s4_alpha");

        await devA.record(
          (
            await invoke(a, "table.rename", {
              rdb,
              branch,
              schema: "public",
              table: "s4_beta",
              newName: "s4_gamma",
              includeTargetId: true,
              local_changes: await devA.local(),
            })
          ).changes,
        );
        await devA.record(
          (
            await invoke(a, "table.rename", {
              rdb,
              branch,
              schema: "public",
              table: "s4_alpha",
              newName: "s4_beta",
              includeTargetId: true,
              local_changes: await devA.local(),
            })
          ).changes,
        );
        const gammaPage = await invoke(a, "table.rows", {
          rdb,
          branch,
          schema: "public",
          table: "s4_gamma",
          local_changes: await devA.local(),
          includeEditSource: true,
        });
        const bGamma = await invoke(a, "row.beginEdit", {
          rdb,
          branch,
          schema: "public",
          table: "s4_gamma",
          relationOid: betaOid,
          row_key: gammaPage.rows[0].rowKey,
          editStamp: gammaPage.rows[0].editStamp,
          local_changes: await devA.local(),
        });
        await devA.record(
          (
            await invoke(a, "row.update", {
              rdb,
              branch,
              schema: "public",
              table: "s4_gamma",
              relationOid: betaOid,
              row_key: gammaPage.rows[0].rowKey,
              originalRowId: bGamma.originalRowId,
              before: bGamma.before,
              values: { title: "from_beta_edited" },
              local_changes: await devA.local(),
            })
          ).changes,
        );
        const newBetaPage = await invoke(a, "table.rows", {
          rdb,
          branch,
          schema: "public",
          table: "s4_beta",
          local_changes: await devA.local(),
          includeEditSource: true,
        });
        const bAlpha = await invoke(a, "row.beginEdit", {
          rdb,
          branch,
          schema: "public",
          table: "s4_beta",
          relationOid: alphaOid,
          row_key: newBetaPage.rows[0].rowKey,
          editStamp: newBetaPage.rows[0].editStamp,
          local_changes: await devA.local(),
        });
        await devA.record(
          (
            await invoke(a, "row.update", {
              rdb,
              branch,
              schema: "public",
              table: "s4_beta",
              relationOid: alphaOid,
              row_key: newBetaPage.rows[0].rowKey,
              originalRowId: bAlpha.originalRowId,
              before: bAlpha.before,
              values: { kind: "from_alpha_edited" },
              local_changes: await devA.local(),
            })
          ).changes,
        );

        const pr = await devA.upload("create_pull_request", {
          body: "S4-3 rename chain",
          draft: false,
        });

        // Querying Diff for shared name `s4_beta` with includeRenames MUST keep the two OIDs separate (0 conflicts)
        const diffBeta = await invoke(b, "dataDiff.get", {
          pullRequestId: pr.requestId,
          rdb,
          schema: "public",
          table: "s4_beta",
          includeConflicts: true,
          includeRenames: true,
        });
        assert.deepEqual(diffBeta.conflicts, []);
        const checked = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pr.requestId,
        });
        assert.notEqual(checked.mergeBlock?.code, "conflicts");
        const checkedTargets = checked.databases.find(
          (d) => d.access === "visible",
        ).targets;
        for (const target of checkedTargets)
          assert.equal(target.conflictCount, 0);

        // Now drop and recreate s4_alpha with same name & new OID!
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`drop table public.s4_alpha`;
          await tx`create table public.s4_alpha (id int primary key, kind text not null)`;
          await tx`insert into public.s4_alpha values (10, 'from_alpha')`;
        });
        await track("public", "s4_alpha");

        const diffReplaced = await invoke(b, "dataDiff.get", {
          pullRequestId: pr.requestId,
          rdb,
          schema: "public",
          table: "s4_beta",
          includeConflicts: true,
          includeRenames: true,
        });
        assert.equal(diffReplaced.conflicts.length, 1);
        assert.equal(diffReplaced.conflicts[0].kind, "identity_unverified");

        const diffGamma = await invoke(b, "dataDiff.get", {
          pullRequestId: pr.requestId,
          rdb,
          schema: "public",
          table: "s4_gamma",
          includeConflicts: true,
          includeRenames: true,
        });
        assert.deepEqual(diffGamma.conflicts, []);

        const checkReplaced = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pr.requestId,
        });
        assert.equal(checkReplaced.mergeBlock?.code, "conflicts");

        await approve(pr.requestId, pr.dataVersion, b);
        await assert.rejects(
          invoke(b, "pullRequest.merge", {
            pullRequestId: pr.requestId,
            expectedDataVersion: pr.dataVersion,
          }),
          { code: "not_mergeable", status: 409 },
        );
        // 0 partial apply: s4_beta was NOT renamed to s4_gamma!
        assert.deepEqual(
          (
            await invoke(b, "table.rows", {
              rdb,
              schema: "public",
              table: "s4_beta",
            })
          ).rows.map((r) => r.values),
          [{ id: "1", title: "from_beta" }],
        );
      });
    },
  );

  await t.test(
    "S4-4: FK and UNIQUE conflicts on renamed table report constraint/insert_collision and roll back atomically",
    async (st) => {
      await withTwoDevices(st, async (ctx) => {
        const { a, b, db, invoke, rdb, branch, devA, track, approve } = ctx;
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`create table public.s4_parents (id int primary key)`;
          await tx`insert into public.s4_parents values (10), (20)`;
          await tx`create table public.s4_fk (id int primary key, code text unique, parent_id int references public.s4_parents(id))`;
          await tx`insert into public.s4_fk values (1, 'C1', 10)`;
        });
        const oid = await track("public", "s4_fk");
        await devA.record(
          (
            await invoke(a, "table.rename", {
              rdb,
              branch,
              schema: "public",
              table: "s4_fk",
              newName: "s4_fk_v2",
              includeTargetId: true,
              local_changes: await devA.local(),
            })
          ).changes,
        );
        const p = await invoke(a, "table.rows", {
          rdb,
          branch,
          schema: "public",
          table: "s4_fk_v2",
          local_changes: await devA.local(),
          includeEditSource: true,
        });
        const b1 = await invoke(a, "row.beginEdit", {
          rdb,
          branch,
          schema: "public",
          table: "s4_fk_v2",
          relationOid: oid,
          row_key: p.rows[0].rowKey,
          editStamp: p.rows[0].editStamp,
          local_changes: await devA.local(),
        });
        await devA.record(
          (
            await invoke(a, "row.update", {
              rdb,
              branch,
              schema: "public",
              table: "s4_fk_v2",
              relationOid: oid,
              row_key: p.rows[0].rowKey,
              originalRowId: b1.originalRowId,
              before: b1.before,
              values: { parent_id: "20" },
              local_changes: await devA.local(),
            })
          ).changes,
        );
        await devA.record(
          (
            await invoke(a, "row.insert", {
              rdb,
              branch,
              schema: "public",
              table: "s4_fk_v2",
              values: { id: "2", code: "C2", parent_id: "10" },
              local_changes: await devA.local(),
            })
          ).changes,
        );
        const pr = await devA.upload("create_pull_request", {
          body: "S4-4 FK+UNIQUE",
          draft: false,
        });
        await approve(pr.requestId, pr.dataVersion, b);

        // Delete parent 20 + insert conflicting UNIQUE code 'C2' in original!
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`delete from public.s4_parents where id=20`;
          await tx`insert into public.s4_fk values (99, 'C2', 10)`;
        });

        const diff = await invoke(b, "dataDiff.get", {
          pullRequestId: pr.requestId,
          rdb,
          schema: "public",
          table: "s4_fk_v2",
          includeConflicts: true,
          includeRenames: true,
        });
        assert.equal(diff.conflicts.length, 2);
        assert.deepEqual(diff.conflicts.map((c) => c.kind).sort(), [
          "constraint",
          "insert_collision",
        ]);

        const checked = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pr.requestId,
        });
        assert.equal(checked.mergeBlock?.code, "conflicts");

        await assert.rejects(
          invoke(b, "pullRequest.merge", {
            pullRequestId: pr.requestId,
            expectedDataVersion: pr.dataVersion,
          }),
          { code: "not_mergeable", status: 409 },
        );
        // 0 partial apply: s4_fk untouched
        assert.deepEqual(
          (
            await invoke(b, "table.rows", {
              rdb,
              schema: "public",
              table: "s4_fk",
              sort: { column: "id", direction: "asc" },
            })
          ).rows.map((r) => r.values),
          [
            { id: "1", code: "C1", parent_id: "10" },
            { id: "99", code: "C2", parent_id: "10" },
          ],
        );
      });
    },
  );

  await t.test(
    "S4-5: Original direct apply conflict after table+column rename classifies update_update with branch column name",
    async (st) => {
      await withTwoDevices(st, async (ctx) => {
        const { a, db, invoke, rdb, origA, track } = ctx;
        await db
          .insert(builtinRdbSettings)
          .values({ workspaceId: rdb, requireReview: false })
          .onConflictDoUpdate({
            target: builtinRdbSettings.workspaceId,
            set: { requireReview: false },
          });
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`create table public.s4_orig (id int primary key, name text not null)`;
          await tx`insert into public.s4_orig values (1, 'Ada')`;
        });
        const oid = await track("public", "s4_orig");
        await origA.record(
          (
            await invoke(a, "table.rename", {
              rdb,
              branch: "original",
              schema: "public",
              table: "s4_orig",
              newName: "s4_orig_v2",
              includeTargetId: true,
              local_changes: await origA.local(),
            })
          ).changes,
        );
        await origA.record(
          (
            await invoke(a, "table.alter", {
              rdb,
              branch: "original",
              schema: "public",
              table: "s4_orig_v2",
              column: "name",
              newName: "full_name",
              includeTargetId: true,
              local_changes: await origA.local(),
            })
          ).changes,
        );
        const p = await invoke(a, "table.rows", {
          rdb,
          branch: "original",
          schema: "public",
          table: "s4_orig_v2",
          local_changes: await origA.local(),
          includeEditSource: true,
        });
        const b1 = await invoke(a, "row.beginEdit", {
          rdb,
          branch: "original",
          schema: "public",
          table: "s4_orig_v2",
          relationOid: oid,
          row_key: p.rows[0].rowKey,
          editStamp: p.rows[0].editStamp,
          local_changes: await origA.local(),
        });
        await origA.record(
          (
            await invoke(a, "row.update", {
              rdb,
              branch: "original",
              schema: "public",
              table: "s4_orig_v2",
              relationOid: oid,
              row_key: p.rows[0].rowKey,
              originalRowId: b1.originalRowId,
              before: b1.before,
              values: { full_name: "Ada-mine" },
              local_changes: await origA.local(),
            })
          ).changes,
        );

        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`update public.s4_orig set name='Ada-other' where id=1`;
        });

        const localChanges = await origA.local();
        const requestId = postId();
        const applied = await invoke(a, "data.apply", {
          rdb,
          requestId,
          dataChanges: localChanges,
        });
        assert.equal(applied.state, "conflicts");
        const conflictId = applied.conflicts[0].id;
        const detail = await invoke(a, "data.getApplyConflict", {
          rdb,
          requestId,
          changeId: conflictId,
          dataChanges: localChanges,
        });
        assert.equal(detail.kind, "update_update");
        assert.ok(detail.choices.includes("keep_mine"));
        assert.equal(detail.columns[0].name, "full_name");
        assert.equal(detail.columns[0].current.text, "Ada-other");
      });
    },
  );
});

test("S5: branch-read.ts allows SQL SELECT with normal index records, aligns with constrained addColumn+UPDATE, and rejects stale index OID with 409", async (t) => {
  await withTwoDevices(t, async (ctx) => {
    const { a, db, invoke, rdb, branch, devA, track } = ctx;
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.s5_parents (id int primary key)`;
      await tx`insert into public.s5_parents values (10)`;
      await tx`create table public.s5_items (id int primary key, label text not null)`;
      await tx`create index s5_items_label_idx on public.s5_items (label)`;
      await tx`insert into public.s5_items values (1, 'alpha'), (2, 'beta')`;
    });
    await track("public", "s5_items");

    await devA.record(
      (
        await invoke(a, "index.drop", {
          rdb,
          branch,
          schema: "public",
          table: "s5_items",
          index: "s5_items_label_idx",
          local_changes: [],
        })
      ).changes,
    );

    // 1. SELECT with index.drop only succeeds
    const q1 = await invoke(a, "data.query", {
      rdb,
      branch,
      query_id: postId(),
      sql: "select id, label from public.s5_items order by id",
      local_changes: await devA.local(),
    });
    assert.deepEqual(q1.rows, [
      ["1", "alpha"],
      ["2", "beta"],
    ]);

    // 2. Add constrained columns (NN+DEF + FK) + SQL UPDATE -> SELECT matches table.rows!
    await devA.record(
      (
        await invoke(a, "table.alter", {
          rdb,
          branch,
          schema: "public",
          table: "s5_items",
          addColumn: {
            name: "status",
            type: "text",
            nullable: false,
            defaultValue: "'new'",
          },
          local_changes: await devA.local(),
        })
      ).changes,
    );
    await devA.record(
      (
        await invoke(a, "table.alter", {
          rdb,
          branch,
          schema: "public",
          table: "s5_items",
          addColumn: {
            name: "parent_id",
            type: "integer",
            nullable: true,
            references: {
              schema: "public",
              table: "s5_parents",
              column: "id",
              onDelete: "RESTRICT",
            },
          },
          local_changes: await devA.local(),
        })
      ).changes,
    );
    await devA.record(
      (
        await invoke(a, "data.execute", {
          rdb,
          branch,
          query_id: postId(),
          sql: "update public.s5_items set status='paid', parent_id=10 where id=1",
          local_changes: await devA.local(),
        })
      ).changes,
    );

    const q2 = await invoke(a, "data.query", {
      rdb,
      branch,
      query_id: postId(),
      sql: "select id, label, status, parent_id from public.s5_items order by id",
      local_changes: await devA.local(),
    });
    const tableView = await invoke(a, "table.rows", {
      rdb,
      branch,
      schema: "public",
      table: "s5_items",
      sort: { column: "id", direction: "asc" },
      local_changes: await devA.local(),
    });
    assert.deepEqual(q2.rows, [
      ["1", "alpha", "paid", "10"],
      ["2", "beta", "new", null],
    ]);
    assert.deepEqual(
      tableView.rows.map((r) => [
        r.values.id,
        r.values.label,
        r.values.status,
        r.values.parent_id,
      ]),
      q2.rows,
    );

    // 3. Stale index OID (drop & recreate table with new OID) -> SELECT rejects with 409 conflict!
    const indexOnly = (await devA.local()).slice(0, 1);
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`drop table public.s5_items`;
      await tx`create table public.s5_items (id int primary key, label text not null)`;
      await tx`insert into public.s5_items values (1, 'recreated')`;
    });
    await assert.rejects(
      invoke(a, "data.query", {
        rdb,
        branch,
        query_id: postId(),
        sql: "select id, label from public.s5_items order by id",
        local_changes: indexOnly,
      }),
      { code: "conflict", status: 409 },
    );
  });
});
