import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepareOriginalRowTracking } from "@work-system/db/original-row-edits";
import { channelMembers } from "@work-system/db/schema/conversations";
import {
  projectIssues,
  projectMembers,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { postId } from "../../local/src/post-id.ts";
import { Runtime } from "../../local/src/runtime.ts";
import { projectPullTableChanges } from "../src/modules/structured-data/branch-table-projection.ts";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

async function withTwoDevices(t, run) {
  const dirA = await mkdtemp(join(tmpdir(), "branch-proj-a-"));
  const dirB = await mkdtemp(join(tmpdir(), "branch-proj-b-"));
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
          .values({ projectId, userId: who.id, role: "member" });
        await db.insert(repositoryGrants).values({
          projectId,
          memberId: who.id,
          state: "granted",
          login: who === a ? "author" : "reviewer",
        });
        await db.insert(channelMembers).values({ channelId, userId: who.id });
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

      const makeDevice = (who, dev) => {
        const scope = {
          rdb,
          branch,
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
        track,
        approve: (pullRequestId, version = 1, who = b) =>
          invoke(who, "thread.create", {
            id: postId(),
            parentThreadId: pullRequestId,
            body: "Approved",
            review: { data_version: version, verdict: "approve" },
          }),
      });
    },
    true,
  );
}

test("(a) a9-a13: concurrent PR + device column add with column/table/schema rename or column drop", async (t) => {
  const cases = [
    {
      id: "a9",
      setup: async (db) => {
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`create table public.c_col_ren (id int primary key, title text)`;
          await tx`insert into public.c_col_ren values (1,'Alpha')`;
        });
      },
      aCalc: (ctx) =>
        ctx.invoke(ctx.a, "table.alter", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          schema: "public",
          table: "c_col_ren",
          local_changes: [],
          addColumn: { name: "note", type: "text" },
        }),
      bCalc: (ctx) =>
        ctx.invoke(ctx.b, "table.alter", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          schema: "public",
          table: "c_col_ren",
          local_changes: [],
          column: "title",
          newName: "label",
        }),
      readTarget: { schema: "public", table: "c_col_ren" },
      bPrV1Target: { schema: "public", table: "c_col_ren" },
      expectedBPrV1: [{ id: "1", label: "Alpha" }],
      expectedCombined: [{ id: "1", label: "Alpha", note: null }],
      canUploadA: true,
    },
    {
      id: "a10",
      setup: async (db) => {
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`create table public.c_col_drop (id int primary key, legacy text)`;
          await tx`insert into public.c_col_drop values (1,'Old')`;
        });
      },
      aCalc: (ctx) =>
        ctx.invoke(ctx.a, "table.alter", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          schema: "public",
          table: "c_col_drop",
          local_changes: [],
          addColumn: { name: "note", type: "text" },
        }),
      bCalc: (ctx) =>
        ctx.invoke(ctx.b, "table.alter", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          schema: "public",
          table: "c_col_drop",
          local_changes: [],
          dropColumn: "legacy",
        }),
      readTarget: { schema: "public", table: "c_col_drop" },
      bPrV1Target: { schema: "public", table: "c_col_drop" },
      expectedBPrV1: [{ id: "1" }],
      expectedCombined: [{ id: "1", note: null }],
      canUploadA: true,
    },
    {
      id: "a11",
      setup: async (db) => {
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`create table public.c_tbl_ren (id int primary key, title text)`;
          await tx`insert into public.c_tbl_ren values (1,'Alpha')`;
        });
      },
      aCalc: (ctx) =>
        ctx.invoke(ctx.a, "table.alter", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          schema: "public",
          table: "c_tbl_ren",
          local_changes: [],
          addColumn: { name: "note", type: "text" },
        }),
      bCalc: (ctx) =>
        ctx.invoke(ctx.b, "table.rename", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          schema: "public",
          table: "c_tbl_ren",
          local_changes: [],
          newName: "c_tbl_ren_v2",
        }),
      readTarget: { schema: "public", table: "c_tbl_ren_v2" },
      origTarget: { schema: "public", table: "c_tbl_ren" },
      bPrV1Target: { schema: "public", table: "c_tbl_ren_v2" },
      expectedBPrV1: [{ id: "1", title: "Alpha" }],
      expectedCombined: [{ id: "1", title: "Alpha", note: null }],
      canUploadA: true,
    },
    {
      id: "a12",
      setup: async (db) => {
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`create schema s_conc`;
          await tx`create table s_conc.orders (id int primary key, title text)`;
          await tx`insert into s_conc.orders values (1,'Alpha')`;
        });
      },
      aCalc: (ctx) =>
        ctx.invoke(ctx.a, "table.alter", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          schema: "s_conc",
          table: "orders",
          local_changes: [],
          addColumn: { name: "note", type: "text" },
        }),
      bCalc: (ctx) =>
        ctx.invoke(ctx.b, "schema.rename", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          schema: "s_conc",
          newName: "s_conc_v2",
          local_changes: [],
        }),
      readTarget: { schema: "s_conc_v2", table: "orders" },
      origTarget: { schema: "s_conc", table: "orders" },
      bPrV1Target: { schema: "s_conc_v2", table: "orders" },
      expectedBPrV1: [{ id: "1", title: "Alpha" }],
      expectedCombined: [{ id: "1", title: "Alpha", note: null }],
      canUploadA: false,
    },
    {
      id: "a13",
      setup: async (db) => {
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`create table public.c_rev (id int primary key, title text)`;
          await tx`insert into public.c_rev values (1,'Alpha')`;
        });
      },
      aCalc: (ctx) =>
        ctx.invoke(ctx.a, "table.rename", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          schema: "public",
          table: "c_rev",
          local_changes: [],
          newName: "c_rev_v2",
        }),
      bCalc: (ctx) =>
        ctx.invoke(ctx.b, "table.alter", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          schema: "public",
          table: "c_rev",
          local_changes: [],
          addColumn: { name: "note", type: "text" },
        }),
      readTarget: { schema: "public", table: "c_rev_v2" },
      origTarget: { schema: "public", table: "c_rev" },
      bPrV1Target: { schema: "public", table: "c_rev" },
      expectedBPrV1: [{ id: "1", title: "Alpha", note: null }],
      expectedCombined: [{ id: "1", title: "Alpha", note: null }],
      canUploadA: true,
    },
  ];

  for (const c of cases) {
    await t.test(c.id, async (st) => {
      await withTwoDevices(st, async (ctx) => {
        await c.setup(ctx.db);
        await ctx.devA.record((await c.aCalc(ctx)).changes);
        await ctx.devB.record((await c.bCalc(ctx)).changes);
        const pr = await ctx.devB.upload("create_pull_request", {
          body: c.id,
          draft: false,
        });
        assert.equal(pr.dataVersion, 1);

        // B sees PR v1 only (never A's local device change).
        const bV1 = await ctx.invoke(ctx.b, "table.rows", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          ...c.bPrV1Target,
          local_changes: [],
        });
        assert.deepEqual(
          bV1.rows.map((r) => r.values),
          c.expectedBPrV1,
        );

        // A sees PR v1 + A's local change at the new branch address without dropping added columns.
        const aPreview = await ctx.invoke(ctx.a, "table.rows", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          ...c.readTarget,
          local_changes: await ctx.devA.local(),
        });
        assert.deepEqual(
          aPreview.rows.map((r) => r.values),
          c.expectedCombined,
        );

        // Renamed-away original address returns 404.
        if (c.origTarget) {
          await assert.rejects(
            ctx.invoke(ctx.a, "table.rows", {
              rdb: ctx.rdb,
              branch: ctx.branch,
              ...c.origTarget,
              local_changes: await ctx.devA.local(),
            }),
            { code: "not_found", status: 404 },
          );
        }

        if (c.canUploadA) {
          const uploaded = await ctx.devA.upload("add_to_pull_request", {
            pullRequestId: pr.requestId,
            expectedDataVersion: pr.dataVersion,
          });
          assert.equal(uploaded.dataVersion, 2);

          // B reading combined PR v2 matches A's PR+device projection.
          const bV2 = await ctx.invoke(ctx.b, "table.rows", {
            rdb: ctx.rdb,
            branch: ctx.branch,
            ...c.readTarget,
            local_changes: [],
          });
          assert.deepEqual(
            bV2.rows.map((r) => r.values),
            c.expectedCombined,
          );
        } else {
          await assert.rejects(
            ctx.devA.upload("add_to_pull_request", {
              pullRequestId: pr.requestId,
              expectedDataVersion: pr.dataVersion,
            }),
            { code: "invalid_input" },
          );
        }
      });
    });
  }
});

test("(a) OID isolation: concurrent addColumn does not attach to a different table or schema sharing the same name", async (t) => {
  await t.test("table rename chain (beta->gamma, alpha->beta) + concurrent local addColumn on original beta", async (st) => {
    await withTwoDevices(st, async (ctx) => {
      await ctx.db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.alpha (id int primary key, kind text)`;
        await tx`insert into public.alpha values (1,'from_alpha')`;
        await tx`create table public.beta (id int primary key, title text)`;
        await tx`insert into public.beta values (2,'from_beta')`;
      });

      // A records addColumn(note) on original public.beta while PR is empty.
      await ctx.devA.record(
        (
          await ctx.invoke(ctx.a, "table.alter", {
            rdb: ctx.rdb,
            branch: ctx.branch,
            schema: "public",
            table: "beta",
            local_changes: [],
            addColumn: { name: "note", type: "text" },
          })
        ).changes,
      );

      // B renames beta -> gamma, then alpha -> beta, and uploads PR.
      await ctx.devB.record(
        (
          await ctx.invoke(ctx.b, "table.rename", {
            rdb: ctx.rdb,
            branch: ctx.branch,
            schema: "public",
            table: "beta",
            local_changes: [],
            newName: "gamma",
          })
        ).changes,
      );
      await ctx.devB.record(
        (
          await ctx.invoke(ctx.b, "table.rename", {
            rdb: ctx.rdb,
            branch: ctx.branch,
            schema: "public",
            table: "alpha",
            local_changes: await ctx.devB.local(),
            newName: "beta",
          })
        ).changes,
      );
      await ctx.devB.upload("create_pull_request", {
        body: "swap names",
        draft: false,
      });

      const localA = await ctx.devA.local();
      // Reading public.beta (which is original alpha) must NOT get beta's note column.
      const betaNow = await ctx.invoke(ctx.a, "table.rows", {
        rdb: ctx.rdb,
        branch: ctx.branch,
        schema: "public",
        table: "beta",
        local_changes: localA,
      });
      assert.deepEqual(
        betaNow.rows.map((r) => r.values),
        [{ id: "1", kind: "from_alpha" }],
      );

      // Reading public.gamma (which is original beta) MUST keep beta's note column.
      const gammaNow = await ctx.invoke(ctx.a, "table.rows", {
        rdb: ctx.rdb,
        branch: ctx.branch,
        schema: "public",
        table: "gamma",
        local_changes: localA,
      });
      assert.deepEqual(
        gammaNow.rows.map((r) => r.values),
        [{ id: "2", title: "from_beta", note: null }],
      );

      // Original alpha address was renamed away.
      await assert.rejects(
        ctx.invoke(ctx.a, "table.rows", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          schema: "public",
          table: "alpha",
          local_changes: localA,
        }),
        { code: "not_found", status: 404 },
      );
    });
  });

  await t.test("schema rename with same table name across schemas (s1->s1_v2) keeps s1.orders and s2.orders isolated by OID", async (st) => {
    await withTwoDevices(st, async (ctx) => {
      await ctx.db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create schema s1`;
        await tx`create table s1.orders (id int primary key, label text)`;
        await tx`insert into s1.orders values (1,'from_s1')`;
        await tx`create schema s2`;
        await tx`create table s2.orders (id int primary key, title text)`;
        await tx`insert into s2.orders values (2,'from_s2')`;
      });

      // A adds `note_s1` to s1.orders and `note_s2` to s2.orders while PR is empty.
      await ctx.devA.record(
        (
          await ctx.invoke(ctx.a, "table.alter", {
            rdb: ctx.rdb,
            branch: ctx.branch,
            schema: "s1",
            table: "orders",
            local_changes: [],
            addColumn: { name: "note_s1", type: "text" },
          })
        ).changes,
      );
      await ctx.devA.record(
        (
          await ctx.invoke(ctx.a, "table.alter", {
            rdb: ctx.rdb,
            branch: ctx.branch,
            schema: "s2",
            table: "orders",
            local_changes: await ctx.devA.local(),
            addColumn: { name: "note_s2", type: "text" },
          })
        ).changes,
      );

      // B renames s1 -> s1_v2 and uploads PR.
      await ctx.devB.record(
        (
          await ctx.invoke(ctx.b, "schema.rename", {
            rdb: ctx.rdb,
            branch: ctx.branch,
            schema: "s1",
            newName: "s1_v2",
            local_changes: [],
          })
        ).changes,
      );
      await ctx.devB.upload("create_pull_request", {
        body: "rename s1",
        draft: false,
      });

      const localA = await ctx.devA.local();
      // s1_v2.orders MUST receive only s1.orders's note_s1, never s2.orders's note_s2.
      const s1Now = await ctx.invoke(ctx.a, "table.rows", {
        rdb: ctx.rdb,
        branch: ctx.branch,
        schema: "s1_v2",
        table: "orders",
        local_changes: localA,
      });
      assert.deepEqual(
        s1Now.rows.map((r) => r.values),
        [{ id: "1", label: "from_s1", note_s1: null }],
      );

      // s2.orders MUST receive only s2.orders's note_s2, never s1.orders's note_s1.
      const s2Now = await ctx.invoke(ctx.a, "table.rows", {
        rdb: ctx.rdb,
        branch: ctx.branch,
        schema: "s2",
        table: "orders",
        local_changes: localA,
      });
      assert.deepEqual(
        s2Now.rows.map((r) => r.values),
        [{ id: "2", title: "from_s2", note_s2: null }],
      );

      // Original s1.orders address was renamed away.
      await assert.rejects(
        ctx.invoke(ctx.a, "table.rows", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          schema: "s1",
          table: "orders",
          local_changes: localA,
        }),
        { code: "not_found", status: 404 },
      );
    });
  });

  await t.test("column name collision (PR rename title->note + local addColumn note) fails cleanly with 409 conflict", async (st) => {
    await withTwoDevices(st, async (ctx) => {
      await ctx.db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.c_collide (id int primary key, title text)`;
        await tx`insert into public.c_collide values (1,'Alpha')`;
      });

      await ctx.devA.record(
        (
          await ctx.invoke(ctx.a, "table.alter", {
            rdb: ctx.rdb,
            branch: ctx.branch,
            schema: "public",
            table: "c_collide",
            local_changes: [],
            addColumn: { name: "note", type: "text" },
          })
        ).changes,
      );
      await ctx.devB.record(
        (
          await ctx.invoke(ctx.b, "table.alter", {
            rdb: ctx.rdb,
            branch: ctx.branch,
            schema: "public",
            table: "c_collide",
            local_changes: [],
            column: "title",
            newName: "note",
          })
        ).changes,
      );
      await ctx.devB.upload("create_pull_request", {
        body: "rename to note",
        draft: false,
      });

      await assert.rejects(
        ctx.invoke(ctx.a, "table.rows", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          schema: "public",
          table: "c_collide",
          local_changes: await ctx.devA.local(),
        }),
        { code: "conflict", status: 409 },
      );
    });
  });
});

test("(c) Unit 3: c1-c3 full row editing (existing update/delete, SQL UPDATE, insert/new-row edit) with witness preservation & adversarial safety, plus c4 guard", async (t) => {
  const cCases = [
    {
      id: "c1-col-rename",
      setup: async (db) => {
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`create table public.c_col_ren (id int primary key, name text not null, note text)`;
          await tx`insert into public.c_col_ren values (1,'Ada','x'), (2,'Del','y'), (3,'Sql','z')`;
        });
      },
      orig: { schema: "public", table: "c_col_ren" },
      branchAddr: { schema: "public", table: "c_col_ren" },
      sortCol: "id",
      stage: (ctx) =>
        ctx.invoke(ctx.a, "table.alter", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          schema: "public",
          table: "c_col_ren",
          local_changes: [],
          column: "name",
          newName: "full_name",
        }),
      editRow1: { full_name: "Ada-edited" },
      updateSqlRow3: "update public.c_col_ren set full_name='Sql-edited' where id=3",
      invalidSql: "update public.c_col_ren set name='Bad' where id=3",
      invalidSqlCode: "invalid_input",
      insert4: { id: "4", full_name: "Bo", note: "new" },
      editInsert4: { full_name: "Bo-edited" },
      insert5: { id: "5", full_name: "Temp", note: null },
      expectedMerged: [
        { id: "1", full_name: "Ada-edited", note: "x" },
        { id: "3", full_name: "Sql-edited", note: "z" },
        { id: "4", full_name: "Bo-edited", note: "new" },
      ],
    },
    {
      id: "c1-pk-rename",
      setup: async (db) => {
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`create table public.c_pk_ren (id int primary key, name text not null)`;
          await tx`insert into public.c_pk_ren values (1,'Ada'), (2,'Del'), (3,'Sql')`;
        });
      },
      orig: { schema: "public", table: "c_pk_ren" },
      branchAddr: { schema: "public", table: "c_pk_ren" },
      sortCol: "item_id",
      stage: (ctx) =>
        ctx.invoke(ctx.a, "table.alter", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          schema: "public",
          table: "c_pk_ren",
          local_changes: [],
          column: "id",
          newName: "item_id",
        }),
      editRow1: { name: "Ada-pk-edited" },
      updateSqlRow3:
        "update public.c_pk_ren set name='Sql-pk-edited' where item_id=3",
      invalidSql: "update public.c_pk_ren set name='Bad' where id=3",
      invalidSqlCode: "invalid_input",
      insert4: { item_id: "4", name: "Bo" },
      editInsert4: { name: "Bo-edited" },
      insert5: { item_id: "5", name: "Temp" },
      expectedMerged: [
        { item_id: "1", name: "Ada-pk-edited" },
        { item_id: "3", name: "Sql-pk-edited" },
        { item_id: "4", name: "Bo-edited" },
      ],
    },
    {
      id: "c2-col-drop",
      setup: async (db) => {
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`create table public.c_col_drop (id int primary key, name text not null, legacy text)`;
          await tx`insert into public.c_col_drop values (1,'Ada','old1'), (2,'Del','old2'), (3,'Sql','old3')`;
        });
      },
      orig: { schema: "public", table: "c_col_drop" },
      branchAddr: { schema: "public", table: "c_col_drop" },
      sortCol: "id",
      stage: (ctx) =>
        ctx.invoke(ctx.a, "table.alter", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          schema: "public",
          table: "c_col_drop",
          local_changes: [],
          dropColumn: "legacy",
        }),
      editRow1: { name: "Ada-edited" },
      updateSqlRow3: "update public.c_col_drop set name='Sql-edited' where id=3",
      invalidSql: "update public.c_col_drop set legacy='Bad' where id=3",
      invalidSqlCode: "invalid_input",
      insert4: { id: "4", name: "Bo" },
      editInsert4: { name: "Bo-edited" },
      insert5: { id: "5", name: "Temp" },
      expectedMerged: [
        { id: "1", name: "Ada-edited" },
        { id: "3", name: "Sql-edited" },
        { id: "4", name: "Bo-edited" },
      ],
    },
    {
      id: "c3-table-rename",
      setup: async (db) => {
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`create table public.c_tbl_ren (id int primary key, name text not null)`;
          await tx`insert into public.c_tbl_ren values (1,'Ada'), (2,'Del'), (3,'Sql')`;
        });
      },
      orig: { schema: "public", table: "c_tbl_ren" },
      branchAddr: { schema: "public", table: "c_tbl_v2" },
      sortCol: "id",
      stage: (ctx) =>
        ctx.invoke(ctx.a, "table.rename", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          schema: "public",
          table: "c_tbl_ren",
          local_changes: [],
          newName: "c_tbl_v2",
        }),
      editRow1: { name: "Ada-edited" },
      updateSqlRow3: "update public.c_tbl_v2 set name='Sql-edited' where id=3",
      invalidSql: "update public.c_tbl_ren set name='Bad' where id=3",
      invalidSqlCode: "not_found",
      insert4: { id: "4", name: "Bo" },
      editInsert4: { name: "Bo-edited" },
      insert5: { id: "5", name: "Temp" },
      expectedMerged: [
        { id: "1", name: "Ada-edited" },
        { id: "3", name: "Sql-edited" },
        { id: "4", name: "Bo-edited" },
      ],
    },
  ];

  for (const c of cCases) {
    await t.test(c.id, async (st) => {
      await withTwoDevices(st, async (ctx) => {
        await c.setup(ctx.db);
        const oid = await ctx.track(c.orig.schema, c.orig.table);
        const [ns] =
          await ctx.db.$client`select relnamespace::bigint::float8 as oid from pg_class where oid=${oid}::oid`;
        await ctx.devA.record((await c.stage(ctx)).changes);

        // table.describe keeps row_editing="supported" (normal definition).
        const desc = await ctx.invoke(ctx.a, "table.describe", {
          rdb: ctx.rdb,
          ...c.orig,
        });
        assert.equal(desc.row_editing, "supported");

        // table.rows with includeEditSource returns relationOid + editStamp and NO temporary banner!
        const initial = await ctx.invoke(ctx.a, "table.rows", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          ...c.branchAddr,
          sort: { column: c.sortCol, direction: "asc" },
          local_changes: await ctx.devA.local(),
          includeEditSource: true,
        });
        assert.equal(initial.relationOid, oid);
        assert.equal(initial.branch_row_editing, undefined);
        assert.ok(initial.rows[0].editStamp);
        assert.ok(initial.rows[1].editStamp);

        // Old/dropped column or old table name SQL UPDATE is cleanly rejected.
        await assert.rejects(
          ctx.invoke(ctx.a, "data.execute", {
            rdb: ctx.rdb,
            branch: ctx.branch,
            query_id: postId(),
            local_changes: await ctx.devA.local(),
            sql: c.invalidSql,
          }),
          { code: c.invalidSqlCode },
        );

        // 1) Existing row 1: inline edit via beginEdit(editStamp) + row.update
        const begin1 = await ctx.invoke(ctx.a, "row.beginEdit", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          ...c.branchAddr,
          relationOid: oid,
          row_key: initial.rows[0].rowKey,
          editStamp: initial.rows[0].editStamp,
          local_changes: await ctx.devA.local(),
        });
        assert.ok(begin1.originalRowId);
        const upd1 = await ctx.invoke(ctx.a, "row.update", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          ...c.branchAddr,
          relationOid: oid,
          row_key: initial.rows[0].rowKey,
          originalRowId: begin1.originalRowId,
          before: begin1.before,
          values: c.editRow1,
          local_changes: await ctx.devA.local(),
        });
        await ctx.devA.record(upd1.changes);

        // 2) Existing row 2: delete via beginEdit(editStamp) + row.delete
        const afterRow1 = await ctx.invoke(ctx.a, "table.rows", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          ...c.branchAddr,
          sort: { column: c.sortCol, direction: "asc" },
          local_changes: await ctx.devA.local(),
          includeEditSource: true,
        });
        assert.equal(afterRow1.rows[0].branch_status, "modified");
        const begin2 = await ctx.invoke(ctx.a, "row.beginEdit", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          ...c.branchAddr,
          relationOid: oid,
          row_key: afterRow1.rows[1].rowKey,
          editStamp: afterRow1.rows[1].editStamp,
          local_changes: await ctx.devA.local(),
        });
        assert.ok(begin2.originalRowId);
        const del2 = await ctx.invoke(ctx.a, "row.delete", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          ...c.branchAddr,
          relationOid: oid,
          row_key: afterRow1.rows[1].rowKey,
          originalRowId: begin2.originalRowId,
          before: begin2.before,
          local_changes: await ctx.devA.local(),
        });
        await ctx.devA.record(del2.changes);

        // 3) Existing row 3: SQL UPDATE via data.execute
        const sqlUpd3 = await ctx.invoke(ctx.a, "data.execute", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          query_id: postId(),
          local_changes: await ctx.devA.local(),
          sql: c.updateSqlRow3,
        });
        assert.equal(sqlUpd3.changes.length, 1);
        assert.ok(sqlUpd3.changes[0].originalRowId);
        await ctx.devA.record(sqlUpd3.changes);

        // 4) Insert row 4 & row 5, edit row 4, delete row 5
        await ctx.devA.record(
          (
            await ctx.invoke(ctx.a, "row.insert", {
              rdb: ctx.rdb,
              branch: ctx.branch,
              ...c.branchAddr,
              values: c.insert4,
              local_changes: await ctx.devA.local(),
            })
          ).changes,
        );
        await ctx.devA.record(
          (
            await ctx.invoke(ctx.a, "row.insert", {
              rdb: ctx.rdb,
              branch: ctx.branch,
              ...c.branchAddr,
              values: c.insert5,
              local_changes: await ctx.devA.local(),
            })
          ).changes,
        );

        const afterInserts = await ctx.devA.local();
        assert.equal(new Set(afterInserts.map((x) => x.targetId)).size, 1);
        const page = await ctx.invoke(ctx.a, "table.rows", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          ...c.branchAddr,
          sort: { column: c.sortCol, direction: "asc" },
          local_changes: afterInserts,
          includeEditSource: true,
        });
        const row4 = page.rows.find((r) => r.values[c.sortCol] === "4");
        const row5 = page.rows.find((r) => r.values[c.sortCol] === "5");
        assert.equal(row4.branch_status, "added");
        assert.equal(row5.branch_status, "added");

        const begin4 = await ctx.invoke(ctx.a, "row.beginEdit", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          ...c.branchAddr,
          relationOid: oid,
          row_key: row4.rowKey,
          local_changes: afterInserts,
        });
        assert.ok(begin4.insertChangeId);
        await ctx.devA.record(
          (
            await ctx.invoke(ctx.a, "row.update", {
              rdb: ctx.rdb,
              branch: ctx.branch,
              ...c.branchAddr,
              relationOid: oid,
              row_key: row4.rowKey,
              insertChangeId: begin4.insertChangeId,
              before: begin4.before,
              values: c.editInsert4,
              local_changes: afterInserts,
            })
          ).changes,
        );

        const localAfter4 = await ctx.devA.local();
        const begin5 = await ctx.invoke(ctx.a, "row.beginEdit", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          ...c.branchAddr,
          relationOid: oid,
          row_key: row5.rowKey,
          local_changes: localAfter4,
        });
        await ctx.devA.record(
          (
            await ctx.invoke(ctx.a, "row.delete", {
              rdb: ctx.rdb,
              branch: ctx.branch,
              ...c.branchAddr,
              relationOid: oid,
              row_key: row5.rowKey,
              insertChangeId: begin5.insertChangeId,
              before: begin5.before,
              local_changes: localAfter4,
            })
          ).changes,
        );

        // Verify handoff helper projectPullTableChanges resolves all 4 row changes under original schema/table.
        const finalLocal = await ctx.devA.local();
        const handoff = projectPullTableChanges(
          finalLocal,
          ctx.rdb,
          finalLocal[0].targetId,
          c.orig,
          oid,
          ns.oid,
        );
        assert.deepEqual(handoff.current, c.branchAddr);
        assert.equal(handoff.rows.length, 4);

        // Upload PR, verify B sees exact projected branch rows (3 live + 1 deleted), approve & merge!
        const pr = await ctx.devA.upload("create_pull_request", {
          body: c.id,
          draft: false,
        });
        const bIssue = await ctx.invoke(ctx.b, "table.rows", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          ...c.branchAddr,
          sort: { column: c.sortCol, direction: "asc" },
          local_changes: [],
        });
        assert.deepEqual(
          bIssue.rows
            .filter((r) => r.branch_status !== "deleted")
            .map((r) => r.values),
          c.expectedMerged,
        );
        assert.equal(
          bIssue.rows.filter((r) => r.branch_status === "deleted").length,
          1,
        );

        await ctx.approve(pr.requestId, pr.dataVersion);
        await ctx.invoke(ctx.b, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: pr.dataVersion,
        });

        // Verify post-merge original table has exact new structure & edited/deleted/inserted rows!
        const merged = await ctx.invoke(ctx.b, "table.rows", {
          rdb: ctx.rdb,
          ...c.branchAddr,
          sort: { column: c.sortCol, direction: "asc" },
        });
        assert.deepEqual(
          merged.rows.map((r) => r.values),
          c.expectedMerged,
        );
      });
    });
  }

  // Adversarial same-row witness safety tests!
  await t.test("witness safety: re-inserted row with same key+values is rejected on merge (no partial apply)", async (st) => {
    await withTwoDevices(st, async (ctx) => {
      await ctx.db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.w_reins (id int primary key, name text not null)`;
        await tx`insert into public.w_reins values (1,'Ada')`;
      });
      const oid = await ctx.track("public", "w_reins");
      await ctx.devA.record(
        (
          await ctx.invoke(ctx.a, "table.rename", {
            rdb: ctx.rdb,
            branch: ctx.branch,
            schema: "public",
            table: "w_reins",
            local_changes: [],
            newName: "w_reins_v2",
          })
        ).changes,
      );
      const page = await ctx.invoke(ctx.a, "table.rows", {
        rdb: ctx.rdb,
        branch: ctx.branch,
        schema: "public",
        table: "w_reins_v2",
        local_changes: await ctx.devA.local(),
        includeEditSource: true,
      });
      const begin = await ctx.invoke(ctx.a, "row.beginEdit", {
        rdb: ctx.rdb,
        branch: ctx.branch,
        schema: "public",
        table: "w_reins_v2",
        relationOid: oid,
        row_key: page.rows[0].rowKey,
        editStamp: page.rows[0].editStamp,
        local_changes: await ctx.devA.local(),
      });
      await ctx.devA.record(
        (
          await ctx.invoke(ctx.a, "row.update", {
            rdb: ctx.rdb,
            branch: ctx.branch,
            schema: "public",
            table: "w_reins_v2",
            relationOid: oid,
            row_key: page.rows[0].rowKey,
            originalRowId: begin.originalRowId,
            before: begin.before,
            values: { name: "Ada-edited" },
            local_changes: await ctx.devA.local(),
          })
        ).changes,
      );
      const pr = await ctx.devA.upload("create_pull_request", {
        body: "reinsert test",
        draft: false,
      });
      await ctx.approve(pr.requestId, pr.dataVersion);

      // Delete original row 1 and re-insert an identical replacement row (1, 'Ada').
      await ctx.db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`delete from public.w_reins where id=1`;
        await tx`insert into public.w_reins values (1,'Ada')`;
      });

      await assert.rejects(
        ctx.invoke(ctx.b, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: pr.dataVersion,
        }),
        { code: "not_mergeable", status: 409 },
      );

      // Original table must remain untouched (still w_reins with 'Ada').
      const origRows = await ctx.invoke(ctx.b, "table.rows", {
        rdb: ctx.rdb,
        schema: "public",
        table: "w_reins",
      });
      assert.deepEqual(
        origRows.rows.map((r) => r.values),
        [{ id: "1", name: "Ada" }],
      );
    });
  });

  await t.test("witness safety: changed original row is rejected on merge after PK rename", async (st) => {
    await withTwoDevices(st, async (ctx) => {
      await ctx.db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.w_changed (id int primary key, name text not null)`;
        await tx`insert into public.w_changed values (1,'Ada')`;
      });
      const oid = await ctx.track("public", "w_changed");
      await ctx.devA.record(
        (
          await ctx.invoke(ctx.a, "table.alter", {
            rdb: ctx.rdb,
            branch: ctx.branch,
            schema: "public",
            table: "w_changed",
            local_changes: [],
            column: "id",
            newName: "item_id",
          })
        ).changes,
      );
      const page = await ctx.invoke(ctx.a, "table.rows", {
        rdb: ctx.rdb,
        branch: ctx.branch,
        schema: "public",
        table: "w_changed",
        local_changes: await ctx.devA.local(),
        includeEditSource: true,
      });
      const begin = await ctx.invoke(ctx.a, "row.beginEdit", {
        rdb: ctx.rdb,
        branch: ctx.branch,
        schema: "public",
        table: "w_changed",
        relationOid: oid,
        row_key: page.rows[0].rowKey,
        editStamp: page.rows[0].editStamp,
        local_changes: await ctx.devA.local(),
      });
      await ctx.devA.record(
        (
          await ctx.invoke(ctx.a, "row.update", {
            rdb: ctx.rdb,
            branch: ctx.branch,
            schema: "public",
            table: "w_changed",
            relationOid: oid,
            row_key: page.rows[0].rowKey,
            originalRowId: begin.originalRowId,
            before: begin.before,
            values: { name: "Ada-edited" },
            local_changes: await ctx.devA.local(),
          })
        ).changes,
      );
      const pr = await ctx.devA.upload("create_pull_request", {
        body: "changed row test",
        draft: false,
      });
      await ctx.approve(pr.requestId, pr.dataVersion);

      // Mutate original row 1 before merge.
      await ctx.db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`update public.w_changed set name='Other' where id=1`;
      });

      await assert.rejects(
        ctx.invoke(ctx.b, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: pr.dataVersion,
        }),
        { code: "not_mergeable", status: 409 },
      );

      // Original table must remain untouched (column still `id`, value still `Other`).
      const origRows = await ctx.invoke(ctx.b, "table.rows", {
        rdb: ctx.rdb,
        schema: "public",
        table: "w_changed",
      });
      assert.deepEqual(
        origRows.rows.map((r) => r.values),
        [{ id: "1", name: "Other" }],
      );
    });
  });

  await t.test("witness safety: same-name replacement table (new OID) is rejected on merge", async (st) => {
    await withTwoDevices(st, async (ctx) => {
      await ctx.db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.w_repl (id int primary key, name text not null, legacy text)`;
        await tx`insert into public.w_repl values (1,'Ada','old')`;
      });
      const oid = await ctx.track("public", "w_repl");
      await ctx.devA.record(
        (
          await ctx.invoke(ctx.a, "table.alter", {
            rdb: ctx.rdb,
            branch: ctx.branch,
            schema: "public",
            table: "w_repl",
            local_changes: [],
            dropColumn: "legacy",
          })
        ).changes,
      );
      const page = await ctx.invoke(ctx.a, "table.rows", {
        rdb: ctx.rdb,
        branch: ctx.branch,
        schema: "public",
        table: "w_repl",
        local_changes: await ctx.devA.local(),
        includeEditSource: true,
      });
      const begin = await ctx.invoke(ctx.a, "row.beginEdit", {
        rdb: ctx.rdb,
        branch: ctx.branch,
        schema: "public",
        table: "w_repl",
        relationOid: oid,
        row_key: page.rows[0].rowKey,
        editStamp: page.rows[0].editStamp,
        local_changes: await ctx.devA.local(),
      });
      await ctx.devA.record(
        (
          await ctx.invoke(ctx.a, "row.update", {
            rdb: ctx.rdb,
            branch: ctx.branch,
            schema: "public",
            table: "w_repl",
            relationOid: oid,
            row_key: page.rows[0].rowKey,
            originalRowId: begin.originalRowId,
            before: begin.before,
            values: { name: "Ada-edited" },
            local_changes: await ctx.devA.local(),
          })
        ).changes,
      );
      const pr = await ctx.devA.upload("create_pull_request", {
        body: "replacement table test",
        draft: false,
      });
      await ctx.approve(pr.requestId, pr.dataVersion);

      // Drop and recreate table with the exact same name, columns, and row (new OID).
      await ctx.db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`drop table public.w_repl`;
        await tx`create table public.w_repl (id int primary key, name text not null, legacy text)`;
        await tx`insert into public.w_repl values (1,'Ada','old')`;
      });
      await ctx.track("public", "w_repl");

      await assert.rejects(
        ctx.invoke(ctx.b, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: pr.dataVersion,
        }),
        { code: "not_mergeable", status: 409 },
      );

      // Replacement table must remain untouched (legacy column and 'Ada' intact).
      const origRows = await ctx.invoke(ctx.b, "table.rows", {
        rdb: ctx.rdb,
        schema: "public",
        table: "w_repl",
      });
      assert.deepEqual(
        origRows.rows.map((r) => r.values),
        [{ id: "1", name: "Ada", legacy: "old" }],
      );
    });
  });

  await t.test("c4-schema-rename blocks old and new schema SQL UPDATE + reports schema_rename_pending", async (st) => {
    await withTwoDevices(st, async (ctx) => {
      await ctx.db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create schema s_c4`;
        await tx`create table s_c4.orders (id int primary key, name text not null)`;
        await tx`insert into s_c4.orders values (1,'Ada')`;
      });
      const oid = await ctx.track("s_c4", "orders");
      await ctx.devA.record(
        (
          await ctx.invoke(ctx.a, "schema.rename", {
            rdb: ctx.rdb,
            branch: ctx.branch,
            schema: "s_c4",
            newName: "s_c4_v2",
            local_changes: [],
          })
        ).changes,
      );
      const localA = await ctx.devA.local();

      const desc = await ctx.invoke(ctx.a, "table.describe", {
        rdb: ctx.rdb,
        schema: "s_c4",
        table: "orders",
      });
      assert.equal(desc.row_editing, "supported");

      const preview = await ctx.invoke(ctx.a, "table.rows", {
        rdb: ctx.rdb,
        branch: ctx.branch,
        schema: "s_c4_v2",
        table: "orders",
        local_changes: localA,
        includeEditSource: true,
      });
      assert.equal(preview.relationOid, undefined);
      assert.equal(preview.branch_row_editing, "schema_rename_pending");
      assert.deepEqual(
        preview.rows.map((r) => r.values),
        [{ id: "1", name: "Ada" }],
      );

      // Both old schema SQL and new schema SQL must be blocked with 409 (no 200 bypass!).
      for (const sqlText of [
        "update s_c4.orders set name='Ada2' where id=1",
        "update s_c4_v2.orders set name='Ada2' where id=1",
      ]) {
        await assert.rejects(
          ctx.invoke(ctx.a, "data.execute", {
            rdb: ctx.rdb,
            branch: ctx.branch,
            query_id: postId(),
            local_changes: localA,
            sql: sqlText,
          }),
          {
            code: "conflict",
            status: 409,
            message: "This branch renames or deletes the schema.",
          },
        );
      }

      // row.insert and row.beginEdit remain blocked with 409.
      await assert.rejects(
        ctx.invoke(ctx.a, "row.insert", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          schema: "s_c4_v2",
          table: "orders",
          values: { id: "2", name: "Bo" },
          local_changes: localA,
        }),
        { code: "conflict", status: 409 },
      );
      await assert.rejects(
        ctx.invoke(ctx.a, "row.beginEdit", {
          rdb: ctx.rdb,
          branch: ctx.branch,
          schema: "s_c4_v2",
          table: "orders",
          relationOid: oid,
          row_key: preview.rows[0].rowKey,
          local_changes: localA,
        }),
        { code: "conflict", status: 409 },
      );
    });
  });
});
