import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepareOriginalRowTracking } from "@work-system/db/original-row-edits";
import { builtinRdbSettings } from "@work-system/db/schema/builtin-rdb";
import { channelMembers, threads } from "@work-system/db/schema/conversations";
import {
  projectIssues,
  projectMembers,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { postId } from "../../local/src/post-id.ts";
import { Runtime } from "../../local/src/runtime.ts";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function withTwoDevices(t, run) {
  const dirA = await mkdtemp(join(tmpdir(), "brr-a-"));
  const dirB = await mkdtemp(join(tmpdir(), "brr-b-"));
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  let deviceA;
  let deviceB;
  let savedOrigin = "";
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
      savedOrigin = serverOrigin;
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
      const { a, b, db, invoke, rdb, projectId, channelId, branch } = fixture;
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
            login: who === a ? "member-a" : "member-b",
          })
          .onConflictDoNothing();
        await db
          .insert(channelMembers)
          .values({ channelId, userId: who.id })
          .onConflictDoNothing();
      }
      await db
        .update(projectIssues)
        .set({ branch: "flow-brr" })
        .where(eq(projectIssues.threadId, branch));

      process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dirB;
      deviceB = new Runtime();
      await deviceB.parent({
        type: "bind",
        accountId: b.id,
        workspaceId: rdb,
        serverOrigin: savedOrigin,
        sessionCookie: b.state.headers.get("cookie"),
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
        const applyOriginal = async (requestId = postId()) => {
          const s = await snapshot();
          return dev.command("local.data.apply", {
            ...scope,
            requestId,
            baseHash: s.hash,
            targetIds: [...new Set(s.changes.map((c) => c.targetId))],
          });
        };
        return {
          scope,
          snapshot,
          record,
          upload,
          applyOriginal,
          local: async () => (await snapshot()).changes,
        };
      };

      let issueNum = 500;
      const makeIssue = async (title) => {
        const [{ id }] = await db.$client`select uuidv7()::text as id`;
        const num = ++issueNum;
        await db.insert(threads).values({
          id,
          channelId,
          rootId: id,
          authorId: a.id,
          type: "issue",
          body: title,
          path: [],
          isPrivate: false,
        });
        await db.insert(projectIssues).values({
          threadId: id,
          projectId,
          number: num,
          title,
          status: "todo",
          priority: "none",
          branch: `brr-${num}`,
        });
        return id;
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

      const approve = (pullRequestId, version = 1, who = a) =>
        invoke(who, "thread.create", {
          id: postId(),
          parentThreadId: pullRequestId,
          body: "Approved",
          review: { data_version: version, verdict: "approve" },
        });

      const historyCount = async () =>
        (await invoke(a, "dataHistory.list", { rdb })).items.length;

      await run({
        ...fixture,
        makeDevice,
        devA: makeDevice(a, deviceA),
        devB: makeDevice(b, deviceB),
        origA: makeDevice(a, deviceA, "original"),
        origB: makeDevice(b, deviceB, "original"),
        deviceA,
        deviceB,
        makeIssue,
        track,
        approve,
        historyCount,
      });
    },
    true,
  );
}

async function editRowUi(
  invoke,
  who,
  dev,
  rdb,
  branch,
  schema,
  table,
  keyVal,
  values,
  keyCol = "id",
) {
  const page = await invoke(who, "table.rows", {
    rdb,
    branch,
    schema,
    table,
    sort: { column: keyCol, direction: "asc" },
    local_changes: await dev.local(),
    includeEditSource: true,
  });
  const row = page.rows.find((r) => r.values[keyCol] === String(keyVal));
  assert.ok(row, `Row ${keyCol}=${keyVal} not found on ${schema}.${table}`);
  assert.ok(row.editStamp, `Missing editStamp on ${schema}.${table}`);
  const begin = await invoke(who, "row.beginEdit", {
    rdb,
    branch,
    schema,
    table,
    relationOid: page.relationOid,
    row_key: row.rowKey,
    editStamp: row.editStamp,
    local_changes: await dev.local(),
  });
  const res = await invoke(who, "row.update", {
    rdb,
    branch,
    schema,
    table,
    relationOid: page.relationOid,
    row_key: row.rowKey,
    originalRowId: begin.originalRowId,
    insertChangeId: begin.insertChangeId,
    before: begin.before,
    values,
    local_changes: await dev.local(),
  });
  await dev.record(res.changes);
  return { page, begin, res };
}

async function deleteRowUi(
  invoke,
  who,
  dev,
  rdb,
  branch,
  schema,
  table,
  keyVal,
  keyCol = "id",
) {
  const page = await invoke(who, "table.rows", {
    rdb,
    branch,
    schema,
    table,
    sort: { column: keyCol, direction: "asc" },
    local_changes: await dev.local(),
    includeEditSource: true,
  });
  const row = page.rows.find((r) => r.values[keyCol] === String(keyVal));
  assert.ok(row, `Row ${keyCol}=${keyVal} not found on ${schema}.${table}`);
  assert.ok(row.editStamp, `Missing editStamp on ${schema}.${table}`);
  const begin = await invoke(who, "row.beginEdit", {
    rdb,
    branch,
    schema,
    table,
    relationOid: page.relationOid,
    row_key: row.rowKey,
    editStamp: row.editStamp,
    local_changes: await dev.local(),
  });
  const res = await invoke(who, "row.delete", {
    rdb,
    branch,
    schema,
    table,
    relationOid: page.relationOid,
    row_key: row.rowKey,
    originalRowId: begin.originalRowId,
    insertChangeId: begin.insertChangeId,
    before: begin.before,
    local_changes: await dev.local(),
  });
  await dev.record(res.changes);
  return { page, begin, res };
}

test("S1a: same-table two-member overlap (A PR table/column rename or drop + B local identity/uuid backfill + post-add update/delete/insert/SQL + timeline) preserves confirmed values and rejects merge cleanly with 0 partial apply", async (t) => {
  const shapes = [
    {
      id: "table-rename",
      table: "ov_tbl",
      branchTable: "ov_tbl_v2",
      editCol: "title",
      insertBase: { id: "4", title: "Four", legacy: "l4" },
      aStage: (invoke, a, rdb, issue) =>
        invoke(a, "table.rename", {
          rdb,
          branch: issue,
          schema: "public",
          table: "ov_tbl",
          newName: "ov_tbl_v2",
          local_changes: [],
        }),
    },
    {
      id: "column-rename",
      table: "ov_col",
      branchTable: "ov_col",
      editCol: "label",
      insertBase: { id: "4", label: "Four", legacy: "l4" },
      aStage: (invoke, a, rdb, issue) =>
        invoke(a, "table.alter", {
          rdb,
          branch: issue,
          schema: "public",
          table: "ov_col",
          column: "title",
          newName: "label",
          local_changes: [],
        }),
    },
    {
      id: "column-drop",
      table: "ov_drop",
      branchTable: "ov_drop",
      editCol: "title",
      insertBase: { id: "4", title: "Four" },
      aStage: (invoke, a, rdb, issue) =>
        invoke(a, "table.alter", {
          rdb,
          branch: issue,
          schema: "public",
          table: "ov_drop",
          dropColumn: "legacy",
          local_changes: [],
        }),
    },
  ];
  const gens = [
    {
      id: "identity",
      colName: "seq_id",
      addColumn: {
        name: "seq_id",
        type: "integer",
        nullable: false,
        defaultValue: "generated by default as identity",
      },
    },
    {
      id: "uuid",
      colName: "token",
      addColumn: {
        name: "token",
        type: "uuid",
        nullable: false,
        unique: true,
        defaultValue: "gen_random_uuid()",
      },
    },
  ];

  await withTwoDevices(t, async (ctx) => {
    const {
      a,
      b,
      db,
      invoke,
      rdb,
      makeDevice,
      deviceA,
      deviceB,
      makeIssue,
      track,
      approve,
      historyCount,
    } = ctx;

    for (const shape of shapes) {
      for (const gen of gens) {
        await t.test(`${shape.id} + ${gen.id}`, async () => {
          const tbl = `${shape.table}_${gen.id}`;
          const branchTbl = shape.id === "table-rename" ? `${tbl}_v2` : tbl;
          await db.$client.begin(async (tx) => {
            await tx`set local role ws_sql_writer`;
            await tx.unsafe(
              `create table public.${tbl} (id int primary key, title text not null, legacy text)`,
            );
            await tx.unsafe(
              `insert into public.${tbl} values (1, 'One', 'l1'), (2, 'Two', 'l2'), (3, 'Three', 'l3')`,
            );
          });
          await track("public", tbl);

          const issue = await makeIssue(`S1a ${shape.id} ${gen.id}`);
          const devA = makeDevice(a, deviceA, issue);
          const devB = makeDevice(b, deviceB, issue);

          // B records a prior insert (id=5) on the column-rename/drop cases to
          // exercise interleaved timeline + reshapeColumns together!
          const withPriorInsert = shape.id !== "table-rename";
          if (withPriorInsert) {
            const insPrior = await invoke(b, "row.insert", {
              rdb,
              branch: issue,
              schema: "public",
              table: tbl,
              values: { id: "5", title: "Five", legacy: "l5" },
              local_changes: [],
            });
            await devB.record(insPrior.changes);
          }

          // B adds generated column on original table while PR is still empty
          const addRes = await invoke(b, "table.alter", {
            rdb,
            branch: issue,
            schema: "public",
            table: tbl,
            addColumn: gen.addColumn,
            includeTargetId: true,
            local_changes: await devB.local(),
          });
          await devB.record(addRes.changes);
          const recordedBackfill = addRes.changes[0].after.backfill.rows;
          const confirmedById = new Map(
            recordedBackfill.map((r) => [
              r.rowKey.oldValues[0].text,
              r.value.text,
            ]),
          );
          assert.equal(confirmedById.size, withPriorInsert ? 4 : 3);
          if (gen.id === "identity") {
            assert.equal(confirmedById.get("1"), "1");
            assert.equal(confirmedById.get("2"), "2");
            assert.equal(confirmedById.get("3"), "3");
            if (withPriorInsert) assert.equal(confirmedById.get("5"), "4");
          } else {
            for (const v of confirmedById.values()) assert.match(v, UUID_RE);
          }

          // A records table/column rename or drop and uploads PR v1
          const aStageRes =
            shape.id === "table-rename"
              ? await invoke(a, "table.rename", {
                  rdb,
                  branch: issue,
                  schema: "public",
                  table: tbl,
                  newName: branchTbl,
                  local_changes: [],
                })
              : shape.id === "column-rename"
                ? await invoke(a, "table.alter", {
                    rdb,
                    branch: issue,
                    schema: "public",
                    table: tbl,
                    column: "title",
                    newName: "label",
                    local_changes: [],
                  })
                : await invoke(a, "table.alter", {
                    rdb,
                    branch: issue,
                    schema: "public",
                    table: tbl,
                    dropColumn: "legacy",
                    local_changes: [],
                  });
          await devA.record(aStageRes.changes);
          const pr = await devA.upload("create_pull_request", {
            body: `S1a ${shape.id} ${gen.id}`,
            draft: false,
          });

          // A reads new address (sees PR structure only, no B local generated col)
          const pageA = await invoke(a, "table.rows", {
            rdb,
            branch: issue,
            schema: "public",
            table: branchTbl,
            sort: { column: "id", direction: "asc" },
            local_changes: [],
          });
          assert.equal(pageA.rows.length, 3);
          const colsA = Object.keys(pageA.rows[0].values);
          assert.equal(colsA.includes(gen.colName), false);
          if (shape.id === "column-rename") assert.ok(colsA.includes("label"));
          if (shape.id === "column-drop")
            assert.equal(colsA.includes("legacy"), false);

          // B reads combined branch at new address (sees PR rename/drop + confirmed backfill values!)
          const pageB0 = await invoke(b, "table.rows", {
            rdb,
            branch: issue,
            schema: "public",
            table: branchTbl,
            sort: { column: "id", direction: "asc" },
            local_changes: await devB.local(),
            includeEditSource: true,
          });
          assert.equal(pageB0.rows.length, withPriorInsert ? 4 : 3);
          for (const row of pageB0.rows) {
            assert.equal(
              row.values[gen.colName],
              confirmedById.get(row.values.id),
            );
            assert.ok(row.editStamp);
          }

          // B updates existing row id=1, deletes id=2, inserts id=4, SQL updates id=3
          await editRowUi(invoke, b, devB, rdb, issue, "public", branchTbl, 1, {
            [shape.editCol]: "One-ui",
          });
          await deleteRowUi(
            invoke,
            b,
            devB,
            rdb,
            issue,
            "public",
            branchTbl,
            2,
          );
          const ins4 = await invoke(b, "row.insert", {
            rdb,
            branch: issue,
            schema: "public",
            table: branchTbl,
            values: shape.insertBase,
            local_changes: await devB.local(),
          });
          await devB.record(ins4.changes);
          const ins4GenVal = ins4.changes[0].after[gen.colName].text;
          if (gen.id === "identity")
            assert.equal(ins4GenVal, withPriorInsert ? "5" : "4");
          else assert.match(ins4GenVal, UUID_RE);

          const sqlRes = await invoke(b, "data.execute", {
            rdb,
            branch: issue,
            query_id: postId(),
            sql: `update public.${branchTbl} set ${shape.editCol} = 'Three-sql' where id = 3`,
            local_changes: await devB.local(),
          });
          await devB.record(sqlRes.changes);

          // Verify B's combined table.rows preserves exact confirmed values on surviving rows
          const pageB1 = await invoke(b, "table.rows", {
            rdb,
            branch: issue,
            schema: "public",
            table: branchTbl,
            sort: { column: "id", direction: "asc" },
            local_changes: await devB.local(),
          });
          const byId = new Map(pageB1.rows.map((r) => [r.values.id, r]));
          assert.equal(byId.get("1").values[shape.editCol], "One-ui");
          assert.equal(
            byId.get("1").values[gen.colName],
            confirmedById.get("1"),
          );
          assert.equal(byId.get("1").branch_status, "modified");
          assert.equal(byId.get("2").branch_status, "deleted");
          assert.equal(byId.get("3").values[shape.editCol], "Three-sql");
          assert.equal(
            byId.get("3").values[gen.colName],
            confirmedById.get("3"),
          );
          assert.equal(byId.get("3").branch_status, "modified");
          assert.equal(byId.get("4").values[gen.colName], ins4GenVal);
          assert.equal(byId.get("4").branch_status, "added");

          // Upload B's changes to PR v2
          const v2 = await devB.upload("add_to_pull_request", {
            pullRequestId: pr.requestId,
            expectedDataVersion: pr.dataVersion,
          });
          // Row diff has 0 row conflicts because backfill + projection replay cleanly
          const diff = await invoke(a, "dataDiff.get", {
            pullRequestId: pr.requestId,
            rdb,
            schema: "public",
            table: branchTbl,
            includeConflicts: true,
            includeRenames: true,
          });
          assert.equal(diff.conflicts.length, 0);

          // table-rename (a6, no stale pre-rename insert) now merges cleanly on
          // v0.1 structure hub; column-rename/drop with a pre-rename/drop insert
          // still conflict safely with 0 partial apply.
          const checked = await invoke(a, "pullRequest.checkData", {
            pullRequestId: pr.requestId,
          });
          const histBefore = await historyCount();
          await approve(pr.requestId, v2.dataVersion, b);
          if (!withPriorInsert) {
            assert.equal(checked.mergeBlock?.code, "review_required");
            const merged = await invoke(a, "pullRequest.merge", {
              pullRequestId: pr.requestId,
              expectedDataVersion: v2.dataVersion,
            });
            assert.equal(merged.state, "merged");
            assert.equal(await historyCount(), histBefore + 1);
            const origRows = await db.$client.unsafe(
              `select id, title, ${gen.colName}::text as gen_val from public.${branchTbl} order by id`,
            );
            assert.deepEqual(
              origRows.map((r) => [r.id, r.title, r.gen_val]),
              [
                [1, "One-ui", confirmedById.get("1")],
                [3, "Three-sql", confirmedById.get("3")],
                [4, "Four", ins4GenVal],
              ],
            );
          } else {
            assert.equal(checked.mergeBlock?.code, "conflicts");
            await assert.rejects(
              invoke(a, "pullRequest.merge", {
                pullRequestId: pr.requestId,
                expectedDataVersion: v2.dataVersion,
              }),
              { code: "not_mergeable", status: 409 },
            );
            assert.equal(await historyCount(), histBefore);
            const origRows = await db.$client.unsafe(
              `select id, title, legacy from public.${tbl} order by id`,
            );
            assert.deepEqual(
              origRows.map((r) => [r.id, r.title, r.legacy]),
              [
                [1, "One", "l1"],
                [2, "Two", "l2"],
                [3, "Three", "l3"],
              ],
            );
            const cols = await db.$client`
              select attname from pg_catalog.pg_attribute
              where attrelid = to_regclass(${`public.${tbl}`})
                and attnum > 0 and not attisdropped
              order by attnum`;
            assert.deepEqual(
              cols.map((c) => c.attname),
              ["id", "title", "legacy"],
            );
          }
        });
      }
    }
  });
});

test("S1b + S2a: two-member combined PR (A PR table/column rename + drop; B local identity + uuid backfill + update/delete) merges with idempotent retry, preserves confirmed values and concurrent non-conflicting edits, plus Original Apply with idempotent retry", async (t) => {
  await withTwoDevices(t, async (ctx) => {
    const {
      a,
      b,
      db,
      invoke,
      rdb,
      branch,
      devA,
      devB,
      origB,
      track,
      approve,
      historyCount,
    } = ctx;

    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.cb_ren (id int primary key, title text not null)`;
      await tx`insert into public.cb_ren values (1, 'R1'), (2, 'R2')`;
      await tx`create table public.cb_cren (id int primary key, title text not null)`;
      await tx`insert into public.cb_cren values (1, 'C1')`;
      await tx`create table public.cb_cdrop (id int primary key, title text not null, legacy text)`;
      await tx`insert into public.cb_cdrop values (1, 'D1', 'old')`;
      await tx`create table public.cb_id (id int primary key, title text not null, memo text not null)`;
      await tx`insert into public.cb_id values (1, 'One', 'm1'), (2, 'Two', 'm2'), (3, 'Three', 'm3')`;
      await tx`create table public.cb_uuid (id int primary key, title text not null, memo text not null)`;
      await tx`insert into public.cb_uuid values (1, 'Alpha', 'u1m'), (2, 'Beta', 'u2m'), (3, 'Gamma', 'u3m')`;
      // Original apply tables
      await tx`create table public.oa_ren (id int primary key, title text not null)`;
      await tx`insert into public.oa_ren values (1, 'OR1')`;
      await tx`create table public.oa_id (id int primary key, title text not null, memo text not null)`;
      await tx`insert into public.oa_id values (1, 'O1', 'om1'), (2, 'O2', 'om2'), (3, 'O3', 'om3')`;
      await tx`create table public.oa_uuid (id int primary key, title text not null)`;
      await tx`insert into public.oa_uuid values (1, 'OU1'), (2, 'OU2')`;
    });
    for (const tbl of [
      "cb_ren",
      "cb_cren",
      "cb_cdrop",
      "cb_id",
      "cb_uuid",
      "oa_ren",
      "oa_id",
      "oa_uuid",
    ])
      await track("public", tbl);

    // A stages table.rename + post-rename edit, column.rename + edit, column.drop + edit -> PR v1
    await devA.record(
      (
        await invoke(a, "table.rename", {
          rdb,
          branch,
          schema: "public",
          table: "cb_ren",
          newName: "cb_ren_v2",
          local_changes: [],
        })
      ).changes,
    );
    await editRowUi(invoke, a, devA, rdb, branch, "public", "cb_ren_v2", 1, {
      title: "R1-renamed",
    });
    await devA.record(
      (
        await invoke(a, "table.alter", {
          rdb,
          branch,
          schema: "public",
          table: "cb_cren",
          column: "title",
          newName: "label",
          local_changes: await devA.local(),
        })
      ).changes,
    );
    await editRowUi(invoke, a, devA, rdb, branch, "public", "cb_cren", 1, {
      label: "C1-renamed",
    });
    await devA.record(
      (
        await invoke(a, "table.alter", {
          rdb,
          branch,
          schema: "public",
          table: "cb_cdrop",
          dropColumn: "legacy",
          local_changes: await devA.local(),
        })
      ).changes,
    );
    await editRowUi(invoke, a, devA, rdb, branch, "public", "cb_cdrop", 1, {
      title: "D1-edited",
    });
    const pr = await devA.upload("create_pull_request", {
      body: "Combined rename/drop PR v1",
      draft: false,
    });

    // B opens new address cb_ren_v2 directly and sees A's renamed table
    const bRenPage = await invoke(b, "table.rows", {
      rdb,
      branch,
      schema: "public",
      table: "cb_ren_v2",
      sort: { column: "id", direction: "asc" },
      local_changes: [],
    });
    assert.deepEqual(
      bRenPage.rows.map((r) => [r.values.id, r.values.title]),
      [
        ["1", "R1-renamed"],
        ["2", "R2"],
      ],
    );

    // B adds identity on cb_id + updates id=1, deletes id=2, inserts id=4, SQL updates id=3
    const addId = await invoke(b, "table.alter", {
      rdb,
      branch,
      schema: "public",
      table: "cb_id",
      addColumn: {
        name: "seq_id",
        type: "integer",
        nullable: false,
        defaultValue: "generated by default as identity",
      },
      includeTargetId: true,
      local_changes: await devB.local(),
    });
    await devB.record(addId.changes);
    await editRowUi(invoke, b, devB, rdb, branch, "public", "cb_id", 1, {
      title: "One-b",
    });
    await deleteRowUi(invoke, b, devB, rdb, branch, "public", "cb_id", 2);
    const ins4 = await invoke(b, "row.insert", {
      rdb,
      branch,
      schema: "public",
      table: "cb_id",
      values: { id: "4", title: "Four", memo: "m4" },
      local_changes: await devB.local(),
    });
    await devB.record(ins4.changes);
    assert.equal(ins4.changes[0].after.seq_id.text, "4");
    const sqlId3 = await invoke(b, "data.execute", {
      rdb,
      branch,
      query_id: postId(),
      sql: "update public.cb_id set title = 'Three-sql' where seq_id = 3",
      local_changes: await devB.local(),
    });
    await devB.record(sqlId3.changes);

    // B adds gen_random_uuid() on cb_uuid + updates id=1, deletes id=2
    const addUuid = await invoke(b, "table.alter", {
      rdb,
      branch,
      schema: "public",
      table: "cb_uuid",
      addColumn: {
        name: "token",
        type: "uuid",
        nullable: false,
        unique: true,
        defaultValue: "gen_random_uuid()",
      },
      includeTargetId: true,
      local_changes: await devB.local(),
    });
    await devB.record(addUuid.changes);
    const uuids = new Map(
      addUuid.changes[0].after.backfill.rows.map((r) => [
        r.rowKey.oldValues[0].text,
        r.value.text,
      ]),
    );
    await editRowUi(invoke, b, devB, rdb, branch, "public", "cb_uuid", 1, {
      title: "Alpha-b",
    });
    await deleteRowUi(invoke, b, devB, rdb, branch, "public", "cb_uuid", 2);

    // Concurrent non-conflicting edit on original cb_uuid.memo and cb_id.memo
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`update public.cb_uuid set memo = 'u1m-concurrent' where id = 1`;
      await tx`update public.cb_id set memo = 'm1-concurrent' where id = 1`;
    });

    // B uploads to PR v2
    const v2 = await devB.upload("add_to_pull_request", {
      pullRequestId: pr.requestId,
      expectedDataVersion: pr.dataVersion,
    });

    // Both A and B see identical rows on PR
    for (const who of [a, b]) {
      const rId = await invoke(who, "table.rows", {
        rdb,
        branch,
        schema: "public",
        table: "cb_id",
        sort: { column: "id", direction: "asc" },
        local_changes: [],
      });
      const liveId = rId.rows
        .filter((r) => r.branch_status !== "deleted")
        .map((r) => [r.values.id, r.values.seq_id, r.values.title]);
      assert.deepEqual(liveId, [
        ["1", "1", "One-b"],
        ["3", "3", "Three-sql"],
        ["4", "4", "Four"],
      ]);
      const rUuid = await invoke(who, "table.rows", {
        rdb,
        branch,
        schema: "public",
        table: "cb_uuid",
        sort: { column: "id", direction: "asc" },
        local_changes: [],
      });
      const liveUuid = rUuid.rows
        .filter((r) => r.branch_status !== "deleted")
        .map((r) => [r.values.id, r.values.token, r.values.title]);
      assert.deepEqual(liveUuid, [
        ["1", uuids.get("1"), "Alpha-b"],
        ["3", uuids.get("3"), "Gamma"],
      ]);
    }

    // Diff & checkData show 0 conflicts (only review_required before approval)
    const checked = await invoke(a, "pullRequest.checkData", {
      pullRequestId: pr.requestId,
    });
    assert.notEqual(checked.mergeBlock?.code, "conflicts");
    for (const target of checked.databases[0].targets) {
      assert.equal(
        target.conflictCount,
        0,
        `Unexpected conflict on ${target.name}`,
      );
    }

    // Approve & verify mergeBlock clears, then merge + idempotent retry
    const histBefore = await historyCount();
    await approve(pr.requestId, v2.dataVersion, b);
    const checkedApproved = await invoke(a, "pullRequest.checkData", {
      pullRequestId: pr.requestId,
    });
    assert.equal(checkedApproved.mergeBlock ?? null, null);
    const merged1 = await invoke(a, "pullRequest.merge", {
      pullRequestId: pr.requestId,
      expectedDataVersion: v2.dataVersion,
    });
    assert.equal(merged1.state, "merged");
    const merged2 = await invoke(a, "pullRequest.merge", {
      pullRequestId: pr.requestId,
      expectedDataVersion: v2.dataVersion,
    });
    assert.equal(merged2.applyId, merged1.applyId);
    assert.equal(await historyCount(), histBefore + 1);

    // Verify original PG: renamed/dropped tables AND surviving confirmed values + concurrent edits!
    const pgRen =
      await db.$client`select id, title from public.cb_ren_v2 order by id`;
    assert.deepEqual(
      pgRen.map((r) => [r.id, r.title]),
      [
        [1, "R1-renamed"],
        [2, "R2"],
      ],
    );
    const pgCren =
      await db.$client`select id, label from public.cb_cren order by id`;
    assert.deepEqual(
      pgCren.map((r) => [r.id, r.label]),
      [[1, "C1-renamed"]],
    );
    const pgId =
      await db.$client`select id, seq_id, title, memo from public.cb_id order by id`;
    assert.deepEqual(
      pgId.map((r) => [r.id, r.seq_id, r.title, r.memo]),
      [
        [1, 1, "One-b", "m1-concurrent"],
        [3, 3, "Three-sql", "m3"],
        [4, 4, "Four", "m4"],
      ],
    );
    // Next identity value advances to 5
    const [nextId] = await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      return tx`insert into public.cb_id (id, title, memo) values (5, 'Five', 'm5') returning seq_id`;
    });
    assert.equal(nextId.seq_id, 5);

    const pgUuid =
      await db.$client`select id, token::text as token, title, memo from public.cb_uuid order by id`;
    assert.deepEqual(
      pgUuid.map((r) => [r.id, r.token, r.title, r.memo]),
      [
        [1, uuids.get("1"), "Alpha-b", "u1m-concurrent"],
        [3, uuids.get("3"), "Gamma", "u3m"],
      ],
    );

    // Original Apply (require_review: false) with rename + identity + uuid + post-add update/delete + idempotent retry
    await db
      .insert(builtinRdbSettings)
      .values({ workspaceId: rdb, requireReview: false })
      .onConflictDoUpdate({
        target: builtinRdbSettings.workspaceId,
        set: { requireReview: false },
      });
    await origB.record(
      (
        await invoke(b, "table.rename", {
          rdb,
          branch: "original",
          schema: "public",
          table: "oa_ren",
          newName: "oa_ren_v2",
          local_changes: [],
        })
      ).changes,
    );
    await editRowUi(
      invoke,
      b,
      origB,
      rdb,
      "original",
      "public",
      "oa_ren_v2",
      1,
      {
        title: "OR1-orig",
      },
    );
    const oaAddId = await invoke(b, "table.alter", {
      rdb,
      branch: "original",
      schema: "public",
      table: "oa_id",
      addColumn: {
        name: "seq_id",
        type: "integer",
        nullable: false,
        defaultValue: "generated by default as identity",
      },
      includeTargetId: true,
      local_changes: await origB.local(),
    });
    await origB.record(oaAddId.changes);
    await editRowUi(invoke, b, origB, rdb, "original", "public", "oa_id", 1, {
      title: "O1-orig",
    });
    await deleteRowUi(invoke, b, origB, rdb, "original", "public", "oa_id", 2);

    const oaAddUuid = await invoke(b, "table.alter", {
      rdb,
      branch: "original",
      schema: "public",
      table: "oa_uuid",
      addColumn: {
        name: "token",
        type: "uuid",
        nullable: false,
        unique: true,
        defaultValue: "gen_random_uuid()",
      },
      includeTargetId: true,
      local_changes: await origB.local(),
    });
    await origB.record(oaAddUuid.changes);
    const oaUuids = new Map(
      oaAddUuid.changes[0].after.backfill.rows.map((r) => [
        r.rowKey.oldValues[0].text,
        r.value.text,
      ]),
    );
    await deleteRowUi(
      invoke,
      b,
      origB,
      rdb,
      "original",
      "public",
      "oa_uuid",
      2,
    );

    // Concurrent non-conflicting edit on oa_id.memo
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`update public.oa_id set memo = 'om1-concurrent' where id = 1`;
    });

    const histBeforeOrig = await historyCount();
    const reqId = postId();
    const snapBefore = await origB.snapshot();
    const apply1 = await origB.applyOriginal(reqId);
    assert.equal(apply1.state, "applied");
    // Direct idempotent retry on server with the same requestId + payload
    const apply2 = await invoke(b, "data.apply", {
      rdb,
      requestId: reqId,
      dataChanges: snapBefore.changes,
    });
    assert.equal(apply2.state, "applied");
    assert.equal(apply2.history.id, apply1.history.id);
    assert.equal(await historyCount(), histBeforeOrig + 1);

    const pgOaId =
      await db.$client`select id, seq_id, title, memo from public.oa_id order by id`;
    assert.deepEqual(
      pgOaId.map((r) => [r.id, r.seq_id, r.title, r.memo]),
      [
        [1, 1, "O1-orig", "om1-concurrent"],
        [3, 3, "O3", "om3"],
      ],
    );
    const pgOaUuid =
      await db.$client`select id, token::text as token, title from public.oa_uuid order by id`;
    assert.deepEqual(
      pgOaUuid.map((r) => [r.id, r.token, r.title]),
      [[1, oaUuids.get("1"), "OU1"]],
    );
  });
});

test("S2b: P-283 generated identity/uuid columns apply through a1-a6, and a7-a8 preserve the backfill across schema renames", async (t) => {
  await withTwoDevices(t, async (ctx) => {
    const {
      a,
      b,
      db,
      invoke,
      rdb,
      makeDevice,
      deviceA,
      makeIssue,
      track,
      approve,
      historyCount,
    } = ctx;
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create schema p283_s`;
      await tx`create table p283_s.items (id int primary key, title text not null)`;
      await tx`insert into p283_s.items values (1, 'One')`;
    });
    await track("p283_s", "items");

    const gens = [
      {
        id: "id",
        col: "seq_id",
        addColumn: {
          name: "seq_id",
          type: "integer",
          nullable: false,
          defaultValue: "generated by default as identity",
        },
      },
      {
        id: "uuid",
        col: "token",
        addColumn: {
          name: "token",
          type: "uuid",
          nullable: false,
          unique: true,
          defaultValue: "gen_random_uuid()",
        },
      },
    ];

    const addGen = async (issue, dev, schema, table, addColumn) => {
      const r = await invoke(a, "table.alter", {
        rdb,
        branch: issue,
        schema,
        table,
        addColumn,
        includeTargetId: true,
        local_changes: await dev.local(),
      });
      await dev.record(r.changes);
      return new Map(
        r.changes[0].after.backfill.rows.map((row) => [
          row.rowKey.oldValues[0].text,
          row.value.text,
        ]),
      );
    };

    const allowedShapes = [
      {
        id: "a1",
        run: async (issue, dev, tbl, gen) => {
          const vals = await addGen(issue, dev, "public", tbl, gen.addColumn);
          const ren = await invoke(a, "table.alter", {
            rdb,
            branch: issue,
            schema: "public",
            table: tbl,
            column: "title",
            newName: "label",
            local_changes: await dev.local(),
          });
          await dev.record(ren.changes);
          return {
            finalTable: tbl,
            titleCol: "label",
            droppedLegacy: false,
            vals,
          };
        },
      },
      {
        id: "a2",
        run: async (issue, dev, tbl, gen) => {
          const vals = await addGen(issue, dev, "public", tbl, gen.addColumn);
          const drop = await invoke(a, "table.alter", {
            rdb,
            branch: issue,
            schema: "public",
            table: tbl,
            dropColumn: "legacy",
            local_changes: await dev.local(),
          });
          await dev.record(drop.changes);
          return {
            finalTable: tbl,
            titleCol: "title",
            droppedLegacy: true,
            vals,
          };
        },
      },
      {
        id: "a3",
        run: async (issue, dev, tbl, gen) => {
          const ren = await invoke(a, "table.alter", {
            rdb,
            branch: issue,
            schema: "public",
            table: tbl,
            column: "title",
            newName: "label",
            local_changes: [],
          });
          await dev.record(ren.changes);
          const vals = await addGen(issue, dev, "public", tbl, gen.addColumn);
          return {
            finalTable: tbl,
            titleCol: "label",
            droppedLegacy: false,
            vals,
          };
        },
      },
      {
        id: "a4",
        run: async (issue, dev, tbl, gen) => {
          const drop = await invoke(a, "table.alter", {
            rdb,
            branch: issue,
            schema: "public",
            table: tbl,
            dropColumn: "legacy",
            local_changes: [],
          });
          await dev.record(drop.changes);
          const vals = await addGen(issue, dev, "public", tbl, gen.addColumn);
          return {
            finalTable: tbl,
            titleCol: "title",
            droppedLegacy: true,
            vals,
          };
        },
      },
      {
        id: "a5",
        run: async (issue, dev, tbl, gen) => {
          const vals = await addGen(issue, dev, "public", tbl, gen.addColumn);
          const ren = await invoke(a, "table.rename", {
            rdb,
            branch: issue,
            schema: "public",
            table: tbl,
            newName: `${tbl}_v2`,
            local_changes: await dev.local(),
          });
          await dev.record(ren.changes);
          return {
            finalTable: `${tbl}_v2`,
            titleCol: "title",
            droppedLegacy: false,
            vals,
          };
        },
      },
      {
        id: "a6",
        run: async (issue, dev, tbl, gen) => {
          const ren = await invoke(a, "table.rename", {
            rdb,
            branch: issue,
            schema: "public",
            table: tbl,
            newName: `${tbl}_v2`,
            local_changes: [],
          });
          await dev.record(ren.changes);
          const vals = await addGen(
            issue,
            dev,
            "public",
            `${tbl}_v2`,
            gen.addColumn,
          );
          return {
            finalTable: `${tbl}_v2`,
            titleCol: "title",
            droppedLegacy: false,
            vals,
          };
        },
      },
    ];

    for (const shape of allowedShapes) {
      for (const gen of gens) {
        const tbl = `p283_${shape.id}_${gen.id}`;
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx.unsafe(
            `create table public.${tbl} (id int primary key, title text not null, legacy text)`,
          );
          await tx.unsafe(
            `insert into public.${tbl} values (1, 'One', 'l1'), (2, 'Two', 'l2')`,
          );
        });
        await track("public", tbl);

        const issue = await makeIssue(`P283 ${shape.id} ${gen.id}`);
        const dev = makeDevice(a, deviceA, issue);
        const { finalTable, titleCol, droppedLegacy, vals } = await shape.run(
          issue,
          dev,
          tbl,
          gen,
        );

        const preview = await invoke(a, "table.rows", {
          rdb,
          branch: issue,
          schema: "public",
          table: finalTable,
          sort: { column: "id", direction: "asc" },
          local_changes: await dev.local(),
        });
        assert.deepEqual(
          preview.rows.map((r) => [
            r.values.id,
            r.values[titleCol],
            r.values[gen.col],
          ]),
          [
            ["1", "One", vals.get("1")],
            ["2", "Two", vals.get("2")],
          ],
        );

        const pr = await dev.upload("create_pull_request", {
          body: `P283 ${shape.id} ${gen.id}`,
          draft: false,
        });
        const checked = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pr.requestId,
        });
        assert.equal(checked.mergeBlock?.code, "review_required");
        const histBefore = await historyCount();
        await approve(pr.requestId, pr.dataVersion, b);
        const merged = await invoke(a, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: pr.dataVersion,
        });
        assert.equal(merged.state, "merged");
        assert.equal(await historyCount(), histBefore + 1);

        const pgRows = await db.$client.unsafe(
          `select id, ${titleCol} as t, ${gen.col}::text as g from public.${finalTable} order by id`,
        );
        assert.deepEqual(
          pgRows.map((r) => [String(r.id), r.t, r.g]),
          [
            ["1", "One", vals.get("1")],
            ["2", "Two", vals.get("2")],
          ],
        );
        const pgCols = await db.$client`
          select attname from pg_catalog.pg_attribute
          where attrelid = to_regclass(${`public.${finalTable}`})
            and attnum > 0 and not attisdropped
          order by attnum`;
        assert.equal(
          pgCols.some((c) => c.attname === "legacy"),
          !droppedLegacy,
        );
      }
    }

    for (const renameFirst of [false, true]) {
      const issue = await makeIssue(
        renameFirst ? "rename before backfill" : "rename after backfill",
      );
      const dev = makeDevice(a, deviceA, issue);
      const rename = async () => {
        const result = await invoke(a, "schema.rename", {
          rdb,
          branch: issue,
          schema: "p283_s",
          newName: "p283_s_v2",
          local_changes: await dev.local(),
        });
        await dev.record(result.changes);
      };
      if (renameFirst) await rename();
      const values = await addGen(
        issue,
        dev,
        renameFirst ? "p283_s_v2" : "p283_s",
        "items",
        gens[0].addColumn,
      );
      if (!renameFirst) await rename();
      const changes = await dev.local();
      assert.equal(changes.length, 2);
      const preview = await invoke(a, "table.rows", {
        rdb,
        branch: issue,
        schema: "p283_s_v2",
        table: "items",
        local_changes: changes,
      });
      assert.equal(preview.rows.length, 1);
      assert.ok(values.has("1"));
      assert.equal(preview.rows[0].values.seq_id, values.get("1"));
    }
  });
});

test("S3: dropping or renaming a key column referenced by backfill rowKey produces conflict and 0 partial apply across branch preview, PR Diff/checkData/merge, and Original Apply", async (t) => {
  await withTwoDevices(t, async (ctx) => {
    const {
      a,
      b,
      db,
      invoke,
      rdb,
      makeDevice,
      deviceA,
      deviceB,
      makeIssue,
      track,
      approve,
      historyCount,
    } = ctx;

    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.k3_drop (code text not null unique, alt text not null unique, title text not null)`;
      await tx`insert into public.k3_drop values ('K1', 'A1', 'One'), ('K2', 'A2', 'Two')`;
      await tx`create table public.k3_ren_pr (id int primary key, title text not null)`;
      await tx`insert into public.k3_ren_pr values (1, 'One'), (2, 'Two')`;
      await tx`create table public.k3_ren_orig (id int primary key, title text not null)`;
      await tx`insert into public.k3_ren_orig values (1, 'One'), (2, 'Two')`;
    });
    await track("public", "k3_drop");
    await track("public", "k3_ren_pr");
    await track("public", "k3_ren_orig");

    // 3a: Original DB drops UNIQUE key column `code` that PR backfill depends on
    {
      const issue = await makeIssue("S3a drop key col");
      const devB = makeDevice(b, deviceB, issue);
      await devB.record(
        (
          await invoke(b, "table.alter", {
            rdb,
            branch: issue,
            schema: "public",
            table: "k3_drop",
            addColumn: {
              name: "seq_id",
              type: "integer",
              nullable: false,
              defaultValue: "generated by default as identity",
            },
            includeTargetId: true,
            local_changes: [],
          })
        ).changes,
      );
      await editRowUi(
        invoke,
        b,
        devB,
        rdb,
        issue,
        "public",
        "k3_drop",
        "K1",
        { title: "One-b" },
        "code",
      );
      const pr = await devB.upload("create_pull_request", {
        body: "S3a",
        draft: false,
      });

      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`alter table public.k3_drop drop column code`;
      });

      await assert.rejects(
        invoke(b, "table.rows", {
          rdb,
          branch: issue,
          schema: "public",
          table: "k3_drop",
          local_changes: [],
        }),
        { code: "conflict", status: 409 },
      );
      const checked = await invoke(a, "pullRequest.checkData", {
        pullRequestId: pr.requestId,
      });
      assert.equal(checked.mergeBlock?.code, "conflicts");
      const diff = await invoke(a, "dataDiff.get", {
        pullRequestId: pr.requestId,
        rdb,
        schema: "public",
        table: "k3_drop",
        includeConflicts: true,
      });
      assert.ok(diff.conflicts.length >= 1);

      const histBefore = await historyCount();
      await approve(pr.requestId, pr.dataVersion, a);
      await assert.rejects(
        invoke(a, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: pr.dataVersion,
        }),
        { code: "not_mergeable", status: 409 },
      );
      assert.equal(await historyCount(), histBefore);
      const cols = await db.$client`
        select attname from pg_catalog.pg_attribute
        where attrelid = to_regclass('public.k3_drop') and attnum > 0 and not attisdropped
        order by attnum`;
      assert.deepEqual(
        cols.map((c) => c.attname),
        ["alt", "title"],
      );
    }

    // 3b: A's PR renames PK column id->item_id while B has local addColumn(identity):
    // attnum tracking preserves backfill across table.rows, row.insert, row.update,
    // PR Diff, checkData, and full merge!
    {
      const issue = await makeIssue("S3b PR rename PK preserves backfill");
      const devA = makeDevice(a, deviceA, issue);
      const devB = makeDevice(b, deviceB, issue);

      const addB = await invoke(b, "table.alter", {
        rdb,
        branch: issue,
        schema: "public",
        table: "k3_ren_pr",
        addColumn: {
          name: "seq_id",
          type: "integer",
          nullable: false,
          defaultValue: "generated by default as identity",
        },
        includeTargetId: true,
        local_changes: [],
      });
      await devB.record(addB.changes);
      assert.deepEqual(addB.changes[0].after.backfill.keyColumnNumbers, [1]);

      await devA.record(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: issue,
            schema: "public",
            table: "k3_ren_pr",
            column: "id",
            newName: "item_id",
            local_changes: [],
          })
        ).changes,
      );
      const pr = await devA.upload("create_pull_request", {
        body: "S3b",
        draft: false,
      });

      // B's combined branch preview & writes follow key column rename by attnum!
      const pageB = await invoke(b, "table.rows", {
        rdb,
        branch: issue,
        schema: "public",
        table: "k3_ren_pr",
        sort: { column: "item_id", direction: "asc" },
        local_changes: await devB.local(),
      });
      assert.deepEqual(
        pageB.rows.map((r) => [
          r.values.item_id,
          r.values.seq_id,
          r.values.title,
        ]),
        [
          ["1", "1", "One"],
          ["2", "2", "Two"],
        ],
      );

      await editRowUi(
        invoke,
        b,
        devB,
        rdb,
        issue,
        "public",
        "k3_ren_pr",
        1,
        { title: "One-b" },
        "item_id",
      );
      const ins3 = await invoke(b, "row.insert", {
        rdb,
        branch: issue,
        schema: "public",
        table: "k3_ren_pr",
        values: { item_id: "3", title: "Three" },
        local_changes: await devB.local(),
      });
      await devB.record(ins3.changes);
      assert.equal(ins3.changes[0].after.seq_id.text, "3");

      // Upload B's changes to PR v2 -> Diff & checkData clean, merge succeeds!
      const v2 = await devB.upload("add_to_pull_request", {
        pullRequestId: pr.requestId,
        expectedDataVersion: pr.dataVersion,
      });
      const diff = await invoke(a, "dataDiff.get", {
        pullRequestId: pr.requestId,
        rdb,
        schema: "public",
        table: "k3_ren_pr",
        includeConflicts: true,
      });
      assert.equal(diff.conflicts.length, 0);
      const checked = await invoke(a, "pullRequest.checkData", {
        pullRequestId: pr.requestId,
      });
      assert.equal(checked.mergeBlock?.code, "review_required");

      const histBefore = await historyCount();
      await approve(pr.requestId, v2.dataVersion, b);
      const merged = await invoke(a, "pullRequest.merge", {
        pullRequestId: pr.requestId,
        expectedDataVersion: v2.dataVersion,
      });
      assert.equal(merged.state, "merged");
      assert.equal(await historyCount(), histBefore + 1);
      const pgRows = await db.$client`
        select item_id, seq_id, title from public.k3_ren_pr order by item_id`;
      assert.deepEqual(
        pgRows.map((r) => [r.item_id, r.seq_id, r.title]),
        [
          [1, 1, "One-b"],
          [2, 2, "Two"],
          [3, 3, "Three"],
        ],
      );
    }

    // 3c: Original DB renames PK id->item_id while PR has uuid backfill + update
    {
      const issue = await makeIssue("S3c original rename PK");
      const devB = makeDevice(b, deviceB, issue);
      await devB.record(
        (
          await invoke(b, "table.alter", {
            rdb,
            branch: issue,
            schema: "public",
            table: "k3_ren_orig",
            addColumn: {
              name: "token",
              type: "uuid",
              nullable: false,
              unique: true,
              defaultValue: "gen_random_uuid()",
            },
            includeTargetId: true,
            local_changes: [],
          })
        ).changes,
      );
      await editRowUi(invoke, b, devB, rdb, issue, "public", "k3_ren_orig", 1, {
        title: "One-b",
      });
      const pr = await devB.upload("create_pull_request", {
        body: "S3c",
        draft: false,
      });

      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`alter table public.k3_ren_orig rename column id to item_id`;
      });

      await assert.rejects(
        invoke(b, "table.rows", {
          rdb,
          branch: issue,
          schema: "public",
          table: "k3_ren_orig",
          local_changes: [],
        }),
        { code: "conflict", status: 409 },
      );
      const checked = await invoke(a, "pullRequest.checkData", {
        pullRequestId: pr.requestId,
      });
      assert.equal(checked.mergeBlock?.code, "conflicts");

      const histBefore = await historyCount();
      await approve(pr.requestId, pr.dataVersion, a);
      await assert.rejects(
        invoke(a, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: pr.dataVersion,
        }),
        { code: "not_mergeable", status: 409 },
      );
      assert.equal(await historyCount(), histBefore);
      const cols = await db.$client`
        select attname from pg_catalog.pg_attribute
        where attrelid = to_regclass('public.k3_ren_orig') and attnum > 0 and not attisdropped
        order by attnum`;
      assert.deepEqual(
        cols.map((c) => c.attname),
        ["item_id", "title"],
      );
    }

    // 3d: Branch-level attempt to drop a key column (PK or UNIQUE) is rejected
    // cleanly at table.alter, and any forged branch drop targeting a backfill key
    // column is rejected with 409 conflict and 0 partial apply!
    {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.k3_drop_sb (id int primary key, title text not null)`;
        await tx`insert into public.k3_drop_sb values (1, 'One'), (2, 'Two')`;
      });
      await track("public", "k3_drop_sb");

      const i1 = await makeIssue("S3d branch drop key rejected");
      const d1 = makeDevice(a, deviceA, i1);
      const addRes = await invoke(a, "table.alter", {
        rdb,
        branch: i1,
        schema: "public",
        table: "k3_drop_sb",
        addColumn: {
          name: "seq_id",
          type: "integer",
          nullable: false,
          defaultValue: "generated by default as identity",
        },
        includeTargetId: true,
        local_changes: [],
      });
      await d1.record(addRes.changes);
      // Product calculator refuses dropping a primary key column on a branch
      await assert.rejects(
        invoke(a, "table.alter", {
          rdb,
          branch: i1,
          schema: "public",
          table: "k3_drop_sb",
          dropColumn: "id",
          local_changes: await d1.local(),
        }),
        { code: "invalid_input", status: 400 },
      );

      // Even if a forged columnDrop record targeting the backfill key column
      // appears in local_changes, branch preview immediately rejects with 409 conflict
      const realDropRes = await invoke(a, "table.alter", {
        rdb,
        branch: i1,
        schema: "public",
        table: "k3_drop_sb",
        dropColumn: "title",
        local_changes: [],
      });
      const addChange = (await d1.local())[0];
      const { branch: _branch, ...dropPayload } = realDropRes.changes[0];
      const forgedDrop = {
        ...dropPayload,
        id: postId(),
        seq: addChange.seq + 1,
        version: addChange.version,
        recordedBy: addChange.recordedBy,
        recordedAgent: addChange.recordedAgent,
        recordedAt: addChange.recordedAt,
        targetId: addChange.targetId,
        before: {
          ...dropPayload.before,
          column: {
            ...dropPayload.before.column,
            name: "id",
            number: 1,
          },
        },
      };
      await assert.rejects(
        invoke(a, "table.rows", {
          rdb,
          branch: i1,
          schema: "public",
          table: "k3_drop_sb",
          local_changes: [...(await d1.local()), forgedDrop],
        }),
        { code: "conflict", status: 409 },
      );
    }
  });
});

test("S4: branch-read.ts SQL SELECT with recordedTableIndex + generated column (including timeline) matches table.rows and rejects stale OID with 409", async (t) => {
  await withTwoDevices(t, async (ctx) => {
    const { a, db, invoke, rdb, makeDevice, deviceA, makeIssue, track } = ctx;
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.br4_id (id int primary key, title text not null)`;
      await tx`create index br4_id_title_idx on public.br4_id (title)`;
      await tx`insert into public.br4_id values (1, 'One'), (2, 'Two'), (3, 'Three')`;
      await tx`create table public.br4_uuid (id int primary key, title text not null)`;
      await tx`insert into public.br4_uuid values (1, 'Alpha'), (2, 'Beta')`;
    });
    await track("public", "br4_id");
    await track("public", "br4_uuid");

    // 4a: index.drop + prior insert + addColumn(identity) + post-add update & delete
    const issue1 = await makeIssue("S4a index.drop + identity");
    const dev1 = makeDevice(a, deviceA, issue1);
    await dev1.record(
      (
        await invoke(a, "index.drop", {
          rdb,
          branch: issue1,
          schema: "public",
          table: "br4_id",
          index: "br4_id_title_idx",
          local_changes: [],
        })
      ).changes,
    );
    await dev1.record(
      (
        await invoke(a, "row.insert", {
          rdb,
          branch: issue1,
          schema: "public",
          table: "br4_id",
          values: { id: "4", title: "Four" },
          local_changes: await dev1.local(),
        })
      ).changes,
    );
    await dev1.record(
      (
        await invoke(a, "table.alter", {
          rdb,
          branch: issue1,
          schema: "public",
          table: "br4_id",
          addColumn: {
            name: "seq_id",
            type: "integer",
            nullable: false,
            defaultValue: "generated by default as identity",
          },
          includeTargetId: true,
          local_changes: await dev1.local(),
        })
      ).changes,
    );
    await editRowUi(invoke, a, dev1, rdb, issue1, "public", "br4_id", 1, {
      title: "One-edited",
    });
    await deleteRowUi(invoke, a, dev1, rdb, issue1, "public", "br4_id", 2);

    const rows1 = await invoke(a, "table.rows", {
      rdb,
      branch: issue1,
      schema: "public",
      table: "br4_id",
      sort: { column: "id", direction: "asc" },
      local_changes: await dev1.local(),
    });
    const sql1 = await invoke(a, "data.query", {
      rdb,
      branch: issue1,
      query_id: postId(),
      sql: "select id, title, seq_id from public.br4_id order by id",
      local_changes: await dev1.local(),
    });
    const expected1 = rows1.rows
      .filter((r) => r.branch_status !== "deleted")
      .map((r) => [r.values.id, r.values.title, r.values.seq_id]);
    assert.deepEqual(expected1, [
      ["1", "One-edited", "1"],
      ["3", "Three", "3"],
      ["4", "Four", "4"],
    ]);
    assert.deepEqual(sql1.rows, expected1);

    // 4b: index.create + addColumn(uuid) -> SQL SELECT matches exact confirmed UUIDs
    const issue2 = await makeIssue("S4b index.create + uuid");
    const dev2 = makeDevice(a, deviceA, issue2);
    const addUuid = await invoke(a, "table.alter", {
      rdb,
      branch: issue2,
      schema: "public",
      table: "br4_uuid",
      addColumn: {
        name: "token",
        type: "uuid",
        nullable: false,
        unique: true,
        defaultValue: "gen_random_uuid()",
      },
      includeTargetId: true,
      local_changes: [],
    });
    await dev2.record(addUuid.changes);
    await dev2.record(
      (
        await invoke(a, "index.create", {
          rdb,
          branch: issue2,
          schema: "public",
          table: "br4_uuid",
          index: "br4_uuid_title_idx",
          columns: ["title"],
          local_changes: await dev2.local(),
        })
      ).changes,
    );
    const rows2 = await invoke(a, "table.rows", {
      rdb,
      branch: issue2,
      schema: "public",
      table: "br4_uuid",
      sort: { column: "id", direction: "asc" },
      local_changes: await dev2.local(),
    });
    const sql2 = await invoke(a, "data.query", {
      rdb,
      branch: issue2,
      query_id: postId(),
      sql: "select id, title, token from public.br4_uuid order by id",
      local_changes: await dev2.local(),
    });
    assert.deepEqual(
      sql2.rows,
      rows2.rows.map((r) => [r.values.id, r.values.title, r.values.token]),
    );

    // 4c: Stale OID (original table dropped & recreated with same name) -> 409 conflict
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`drop table public.br4_uuid`;
      await tx`create table public.br4_uuid (id int primary key, title text not null)`;
      await tx`insert into public.br4_uuid values (1, 'Alpha'), (2, 'Beta')`;
    });
    await assert.rejects(
      invoke(a, "data.query", {
        rdb,
        branch: issue2,
        query_id: postId(),
        sql: "select id, title, token from public.br4_uuid order by id",
        local_changes: await dev2.local(),
      }),
      { code: "conflict", status: 409 },
    );
  });
});

test("S5: adversarial safety in combined PR (re-inserted same key+value, same-cell concurrent edit, same-name table replacement) rejects with 0 partial apply across all tables in the PR", async (t) => {
  await withTwoDevices(t, async (ctx) => {
    const {
      a,
      b,
      db,
      invoke,
      rdb,
      makeDevice,
      deviceA,
      deviceB,
      makeIssue,
      track,
      approve,
      historyCount,
    } = ctx;

    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.adv_ren (id int primary key, title text not null)`;
      await tx`insert into public.adv_ren values (1, 'KeepName')`;
      await tx`create table public.adv_reins (id int primary key, title text not null)`;
      await tx`insert into public.adv_reins values (1, 'One'), (2, 'Two')`;
      await tx`create table public.adv_cell (id int primary key, title text not null, memo text not null)`;
      await tx`insert into public.adv_cell values (1, 'One', 'm1'), (2, 'Two', 'm2')`;
      await tx`create table public.adv_replace (id int primary key, title text not null)`;
      await tx`insert into public.adv_replace values (1, 'One')`;
    });
    for (const tbl of ["adv_ren", "adv_reins", "adv_cell", "adv_replace"])
      await track("public", tbl);

    // 5a: Delete + re-insert identical key & value on generated-col table in a PR that also renames adv_ren
    {
      const issue = await makeIssue("S5a reinsert");
      const devA = makeDevice(a, deviceA, issue);
      const devB = makeDevice(b, deviceB, issue);
      await devA.record(
        (
          await invoke(a, "table.rename", {
            rdb,
            branch: issue,
            schema: "public",
            table: "adv_ren",
            newName: "adv_ren_v2",
            local_changes: [],
          })
        ).changes,
      );
      const pr = await devA.upload("create_pull_request", {
        body: "S5a",
        draft: false,
      });
      await devB.record(
        (
          await invoke(b, "table.alter", {
            rdb,
            branch: issue,
            schema: "public",
            table: "adv_reins",
            addColumn: {
              name: "seq_id",
              type: "integer",
              nullable: false,
              defaultValue: "generated by default as identity",
            },
            includeTargetId: true,
            local_changes: [],
          })
        ).changes,
      );
      await editRowUi(invoke, b, devB, rdb, issue, "public", "adv_reins", 1, {
        title: "One-b",
      });
      const v2 = await devB.upload("add_to_pull_request", {
        pullRequestId: pr.requestId,
        expectedDataVersion: pr.dataVersion,
      });

      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`delete from public.adv_reins where id = 1`;
        await tx`insert into public.adv_reins values (1, 'One')`;
      });

      const diff = await invoke(a, "dataDiff.get", {
        pullRequestId: pr.requestId,
        rdb,
        schema: "public",
        table: "adv_reins",
        includeConflicts: true,
      });
      assert.equal(diff.conflicts[0]?.kind, "identity_unverified");
      const checked = await invoke(a, "pullRequest.checkData", {
        pullRequestId: pr.requestId,
      });
      assert.equal(checked.mergeBlock?.code, "conflicts");

      const histBefore = await historyCount();
      await approve(pr.requestId, v2.dataVersion, b);
      await assert.rejects(
        invoke(a, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: v2.dataVersion,
        }),
        { code: "not_mergeable", status: 409 },
      );
      assert.equal(await historyCount(), histBefore);
      // adv_ren MUST NOT have been renamed (atomic rollback across whole PR!)
      const [stillOld] =
        await db.$client`select to_regclass('public.adv_ren')::text as name`;
      assert.ok(stillOld.name);
    }

    // 5b: Same-cell concurrent edit (update_update & delete_update) -> rejected, 0 partial apply
    {
      const issue = await makeIssue("S5b same-cell");
      const devA = makeDevice(a, deviceA, issue);
      await devA.record(
        (
          await invoke(a, "table.rename", {
            rdb,
            branch: issue,
            schema: "public",
            table: "adv_ren",
            newName: "adv_ren_v2",
            local_changes: [],
          })
        ).changes,
      );
      await devA.record(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: issue,
            schema: "public",
            table: "adv_cell",
            addColumn: {
              name: "token",
              type: "uuid",
              nullable: false,
              unique: true,
              defaultValue: "gen_random_uuid()",
            },
            includeTargetId: true,
            local_changes: await devA.local(),
          })
        ).changes,
      );
      await editRowUi(invoke, a, devA, rdb, issue, "public", "adv_cell", 1, {
        title: "One-pr",
      });
      await deleteRowUi(invoke, a, devA, rdb, issue, "public", "adv_cell", 2);
      const pr = await devA.upload("create_pull_request", {
        body: "S5b",
        draft: false,
      });

      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`update public.adv_cell set title = 'One-orig' where id = 1`;
        await tx`update public.adv_cell set title = 'Two-orig' where id = 2`;
      });

      const diff = await invoke(b, "dataDiff.get", {
        pullRequestId: pr.requestId,
        rdb,
        schema: "public",
        table: "adv_cell",
        includeConflicts: true,
      });
      const kinds = new Set(diff.conflicts.map((c) => c.kind));
      assert.deepEqual(kinds, new Set(["update_update", "delete_update"]));

      const histBefore = await historyCount();
      await approve(pr.requestId, pr.dataVersion, b);
      await assert.rejects(
        invoke(b, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: pr.dataVersion,
        }),
        { code: "not_mergeable", status: 409 },
      );
      assert.equal(await historyCount(), histBefore);
      const [stillOld] =
        await db.$client`select to_regclass('public.adv_ren')::text as name`;
      assert.ok(stillOld.name);
    }

    // 5c: Same-name replacement table (new OID) -> identity_unverified, merge 409, 0 partial apply
    {
      const issue = await makeIssue("S5c replacement table");
      const devA = makeDevice(a, deviceA, issue);
      await devA.record(
        (
          await invoke(a, "table.rename", {
            rdb,
            branch: issue,
            schema: "public",
            table: "adv_ren",
            newName: "adv_ren_v2",
            local_changes: [],
          })
        ).changes,
      );
      await devA.record(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: issue,
            schema: "public",
            table: "adv_replace",
            addColumn: {
              name: "seq_id",
              type: "integer",
              nullable: false,
              defaultValue: "generated by default as identity",
            },
            includeTargetId: true,
            local_changes: await devA.local(),
          })
        ).changes,
      );
      await editRowUi(invoke, a, devA, rdb, issue, "public", "adv_replace", 1, {
        title: "One-pr",
      });
      const pr = await devA.upload("create_pull_request", {
        body: "S5c",
        draft: false,
      });

      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`drop table public.adv_replace`;
        await tx`create table public.adv_replace (id int primary key, title text not null)`;
        await tx`insert into public.adv_replace values (1, 'One')`;
      });
      await track("public", "adv_replace");

      const diff = await invoke(b, "dataDiff.get", {
        pullRequestId: pr.requestId,
        rdb,
        schema: "public",
        table: "adv_replace",
        includeConflicts: true,
      });
      assert.equal(diff.conflicts[0]?.kind, "identity_unverified");
      const checked = await invoke(b, "pullRequest.checkData", {
        pullRequestId: pr.requestId,
      });
      assert.equal(checked.mergeBlock?.code, "conflicts");

      const histBefore = await historyCount();
      await approve(pr.requestId, pr.dataVersion, b);
      await assert.rejects(
        invoke(b, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: pr.dataVersion,
        }),
        { code: "not_mergeable", status: 409 },
      );
      assert.equal(await historyCount(), histBefore);
      const [stillOld] =
        await db.$client`select to_regclass('public.adv_ren')::text as name`;
      assert.ok(stillOld.name);
    }
  });
});

test("S6: key column renames (PK and UNIQUE, same-branch and two-member PR, both orders and multi-step, PR merge and Original Apply) preserve confirmed generated backfills by attnum", async (t) => {
  await withTwoDevices(t, async (ctx) => {
    const {
      a,
      b,
      db,
      invoke,
      rdb,
      makeDevice,
      deviceA,
      deviceB,
      origB,
      makeIssue,
      track,
      approve,
      historyCount,
    } = ctx;

    // 6a: Same-branch PK rename + generated columns in both orders and multi-step:
    //   add(identity) -> rename(id -> item_id) -> add(uuid) -> update/delete/insert -> PR merge
    {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.k6_pk_chain (id int primary key, title text not null)`;
        await tx`insert into public.k6_pk_chain values (1, 'One'), (2, 'Two'), (3, 'Three')`;
      });
      await track("public", "k6_pk_chain");

      const issue = await makeIssue("S6a PK rename chain");
      const dev = makeDevice(a, deviceA, issue);
      const addId = await invoke(a, "table.alter", {
        rdb,
        branch: issue,
        schema: "public",
        table: "k6_pk_chain",
        addColumn: {
          name: "seq_id",
          type: "integer",
          nullable: false,
          defaultValue: "generated by default as identity",
        },
        includeTargetId: true,
        local_changes: [],
      });
      await dev.record(addId.changes);
      const idVals = new Map(
        addId.changes[0].after.backfill.rows.map((r) => [
          r.rowKey.oldValues[0].text,
          r.value.text,
        ]),
      );

      const ren = await invoke(a, "table.alter", {
        rdb,
        branch: issue,
        schema: "public",
        table: "k6_pk_chain",
        column: "id",
        newName: "item_id",
        local_changes: await dev.local(),
      });
      await dev.record(ren.changes);

      const addUuid = await invoke(a, "table.alter", {
        rdb,
        branch: issue,
        schema: "public",
        table: "k6_pk_chain",
        addColumn: {
          name: "token",
          type: "uuid",
          nullable: false,
          unique: true,
          defaultValue: "gen_random_uuid()",
        },
        includeTargetId: true,
        local_changes: await dev.local(),
      });
      await dev.record(addUuid.changes);
      assert.deepEqual(addUuid.changes[0].after.backfill.keyColumnNumbers, [1]);
      const uuidVals = new Map(
        addUuid.changes[0].after.backfill.rows.map((r) => [
          r.rowKey.oldValues[0].text,
          r.value.text,
        ]),
      );

      const preview = await invoke(a, "table.rows", {
        rdb,
        branch: issue,
        schema: "public",
        table: "k6_pk_chain",
        sort: { column: "item_id", direction: "asc" },
        local_changes: await dev.local(),
      });
      assert.deepEqual(
        preview.rows.map((r) => [
          r.values.item_id,
          r.values.seq_id,
          r.values.token,
        ]),
        [
          ["1", idVals.get("1"), uuidVals.get("1")],
          ["2", idVals.get("2"), uuidVals.get("2")],
          ["3", idVals.get("3"), uuidVals.get("3")],
        ],
      );

      await editRowUi(
        invoke,
        a,
        dev,
        rdb,
        issue,
        "public",
        "k6_pk_chain",
        1,
        { title: "One-edited" },
        "item_id",
      );
      await deleteRowUi(
        invoke,
        a,
        dev,
        rdb,
        issue,
        "public",
        "k6_pk_chain",
        2,
        "item_id",
      );
      const ins4 = await invoke(a, "row.insert", {
        rdb,
        branch: issue,
        schema: "public",
        table: "k6_pk_chain",
        values: { item_id: "4", title: "Four" },
        local_changes: await dev.local(),
      });
      await dev.record(ins4.changes);
      assert.equal(ins4.changes[0].after.seq_id.text, "4");
      const ins4Token = ins4.changes[0].after.token.text;

      const pr = await dev.upload("create_pull_request", {
        body: "S6a PK chain",
        draft: false,
      });
      const diff = await invoke(b, "dataDiff.get", {
        pullRequestId: pr.requestId,
        rdb,
        schema: "public",
        table: "k6_pk_chain",
        includeConflicts: true,
      });
      assert.equal(diff.conflicts.length, 0);
      const checked = await invoke(b, "pullRequest.checkData", {
        pullRequestId: pr.requestId,
      });
      assert.equal(checked.mergeBlock?.code, "review_required");

      const histBefore = await historyCount();
      await approve(pr.requestId, pr.dataVersion, b);
      const merged = await invoke(a, "pullRequest.merge", {
        pullRequestId: pr.requestId,
        expectedDataVersion: pr.dataVersion,
      });
      assert.equal(merged.state, "merged");
      assert.equal(await historyCount(), histBefore + 1);

      const pgRows = await db.$client`
        select item_id, seq_id, token::text as token, title
        from public.k6_pk_chain order by item_id`;
      assert.deepEqual(
        pgRows.map((r) => [r.item_id, r.seq_id, r.token, r.title]),
        [
          [1, 1, uuidVals.get("1"), "One-edited"],
          [3, 3, uuidVals.get("3"), "Three"],
          [4, 4, ins4Token, "Four"],
        ],
      );
    }

    // 6b: Same-branch UNIQUE key (no PK) rename + uuid & identity backfill in both orders,
    // verified through Original Apply (require_review: false) + idempotent retry!
    {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.k6_uniq_ren_add (code text not null unique, title text not null)`;
        await tx`insert into public.k6_uniq_ren_add values ('K1', 'One'), ('K2', 'Two')`;
        await tx`create table public.k6_uniq_add_ren (code text not null unique, title text not null)`;
        await tx`insert into public.k6_uniq_add_ren values ('K1', 'One'), ('K2', 'Two')`;
      });
      await track("public", "k6_uniq_ren_add");
      await track("public", "k6_uniq_add_ren");

      await db
        .insert(builtinRdbSettings)
        .values({ workspaceId: rdb, requireReview: false })
        .onConflictDoUpdate({
          target: builtinRdbSettings.workspaceId,
          set: { requireReview: false },
        });

      // Order 1: rename(code -> sku) -> addColumn(uuid)
      await origB.record(
        (
          await invoke(b, "table.alter", {
            rdb,
            branch: "original",
            schema: "public",
            table: "k6_uniq_ren_add",
            column: "code",
            newName: "sku",
            local_changes: [],
          })
        ).changes,
      );
      const addU = await invoke(b, "table.alter", {
        rdb,
        branch: "original",
        schema: "public",
        table: "k6_uniq_ren_add",
        addColumn: {
          name: "token",
          type: "uuid",
          nullable: false,
          unique: true,
          defaultValue: "gen_random_uuid()",
        },
        includeTargetId: true,
        local_changes: await origB.local(),
      });
      await origB.record(addU.changes);
      const uMap = new Map(
        addU.changes[0].after.backfill.rows.map((r) => [
          r.rowKey.oldValues[0].text,
          r.value.text,
        ]),
      );

      // Order 2: addColumn(identity) -> rename(code -> sku)
      const addI = await invoke(b, "table.alter", {
        rdb,
        branch: "original",
        schema: "public",
        table: "k6_uniq_add_ren",
        addColumn: {
          name: "seq_id",
          type: "integer",
          nullable: false,
          defaultValue: "generated by default as identity",
        },
        includeTargetId: true,
        local_changes: await origB.local(),
      });
      await origB.record(addI.changes);
      await origB.record(
        (
          await invoke(b, "table.alter", {
            rdb,
            branch: "original",
            schema: "public",
            table: "k6_uniq_add_ren",
            column: "code",
            newName: "sku",
            local_changes: await origB.local(),
          })
        ).changes,
      );

      const reqId = postId();
      const snapBefore = await origB.snapshot();
      const firstApply = await origB.applyOriginal(reqId);
      assert.equal(firstApply.state, "applied");
      const retryApply = await invoke(b, "data.apply", {
        rdb,
        requestId: reqId,
        dataChanges: snapBefore.changes,
      });
      assert.equal(retryApply.state, "applied");
      assert.equal(retryApply.history.id, firstApply.history.id);

      const pg1 = await db.$client`
        select sku, token::text as token, title from public.k6_uniq_ren_add order by sku`;
      assert.deepEqual(
        pg1.map((r) => [r.sku, r.token, r.title]),
        [
          ["K1", uMap.get("K1"), "One"],
          ["K2", uMap.get("K2"), "Two"],
        ],
      );
      const pg2 = await db.$client`
        select sku, seq_id, title from public.k6_uniq_add_ren order by sku`;
      assert.deepEqual(
        pg2.map((r) => [r.sku, r.seq_id, r.title]),
        [
          ["K1", 1, "One"],
          ["K2", 2, "Two"],
        ],
      );
      await db
        .insert(builtinRdbSettings)
        .values({ workspaceId: rdb, requireReview: true })
        .onConflictDoUpdate({
          target: builtinRdbSettings.workspaceId,
          set: { requireReview: true },
        });
    }

    // 6c: Two-member open PR UNIQUE key rename:
    //   A uploads PR v1 rename(code -> sku); B adds uuid column + edits under sku -> PR v2 -> merge!
    {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.k6_pr_uniq (code text not null unique, title text not null)`;
        await tx`insert into public.k6_pr_uniq values ('K1', 'One'), ('K2', 'Two')`;
      });
      await track("public", "k6_pr_uniq");

      const issue = await makeIssue("S6c two-member UNIQUE rename");
      const devA = makeDevice(a, deviceA, issue);
      const devB = makeDevice(b, deviceB, issue);

      await devA.record(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: issue,
            schema: "public",
            table: "k6_pr_uniq",
            column: "code",
            newName: "sku",
            local_changes: [],
          })
        ).changes,
      );
      const pr = await devA.upload("create_pull_request", {
        body: "S6c v1",
        draft: false,
      });

      const addB = await invoke(b, "table.alter", {
        rdb,
        branch: issue,
        schema: "public",
        table: "k6_pr_uniq",
        addColumn: {
          name: "token",
          type: "uuid",
          nullable: false,
          unique: true,
          defaultValue: "gen_random_uuid()",
        },
        includeTargetId: true,
        local_changes: [],
      });
      await devB.record(addB.changes);
      const uMap = new Map(
        addB.changes[0].after.backfill.rows.map((r) => [
          r.rowKey.oldValues[0].text,
          r.value.text,
        ]),
      );

      await editRowUi(
        invoke,
        b,
        devB,
        rdb,
        issue,
        "public",
        "k6_pr_uniq",
        "K1",
        { title: "One-b" },
        "sku",
      );

      const v2 = await devB.upload("add_to_pull_request", {
        pullRequestId: pr.requestId,
        expectedDataVersion: pr.dataVersion,
      });
      const checked = await invoke(a, "pullRequest.checkData", {
        pullRequestId: pr.requestId,
      });
      assert.equal(checked.mergeBlock?.code, "review_required");
      await approve(pr.requestId, v2.dataVersion, b);
      const merged = await invoke(a, "pullRequest.merge", {
        pullRequestId: pr.requestId,
        expectedDataVersion: v2.dataVersion,
      });
      assert.equal(merged.state, "merged");

      const pgRows = await db.$client`
        select sku, token::text as token, title from public.k6_pr_uniq order by sku`;
      assert.deepEqual(
        pgRows.map((r) => [r.sku, r.token, r.title]),
        [
          ["K1", uMap.get("K1"), "One-b"],
          ["K2", uMap.get("K2"), "Two"],
        ],
      );
    }
  });
});
