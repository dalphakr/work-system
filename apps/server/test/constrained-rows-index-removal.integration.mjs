import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepareOriginalRowTracking } from "@work-system/db/original-row-edits";
import { channelMembers, threads } from "@work-system/db/schema/conversations";
import {
  projectIssues,
  projectMembers,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { postId } from "../../../apps/local/src/post-id.ts";
import { Runtime } from "../../../apps/local/src/runtime.ts";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

// Integration acceptance for #2061 (constrained column add + existing-row edits)
// combined with P-283 unit 4 (stacked index removal & same-name recreation).
test("combines index removal, constrained column additions, and existing-row edits across Issue PR merge, conflict rollback, and Original apply/retry", async (t) => {
  const dirA = await mkdtemp(join(tmpdir(), "crir-a-"));
  const dirB = await mkdtemp(join(tmpdir(), "crir-b-"));
  const oldLocalDir = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  let deviceA;
  let deviceB;
  let boundOrigin;
  t.after(async () => {
    deviceA?.close();
    deviceB?.close();
    if (oldLocalDir === undefined)
      delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = oldLocalDir;
    await rm(dirA, { recursive: true, force: true });
    await rm(dirB, { recursive: true, force: true });
  });

  await exerciseRowPreview(
    t,
    async ({ memberId, workspaceId, serverOrigin, sessionCookie }) => {
      boundOrigin = serverOrigin;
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
    async ({ a, b, db, invoke, rdb, projectId, channelId, branch }) => {
      const pg = db.$client;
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

      process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dirB;
      deviceB = new Runtime();
      await deviceB.parent({
        type: "bind",
        accountId: b.id,
        workspaceId: rdb,
        serverOrigin: boundOrigin,
        sessionCookie: b.state.headers.get("cookie"),
      });

      const track = async (schema, table) => {
        const [row] =
          await pg`select to_regclass(${`${schema}.${table}`})::oid::int8::float8 as oid`;
        await db.transaction((tx) =>
          prepareOriginalRowTracking(
            tx,
            { workspaceId: rdb, rdbId: rdb, memberId: a.id },
            { schema, table, relationOid: row.oid },
          ),
        );
        return row.oid;
      };

      const makeDevice = (who, dev, targetBranch) => {
        const scope = {
          rdb,
          branch: targetBranch,
          expectedWorkspaceId: rdb,
          expectedMemberId: who.id,
        };
        const snapshot = () => dev.command("local.data.getChanges", scope);
        const record = async (changes) => {
          const snap = await snapshot();
          return dev.command("local.data.record", {
            ...scope,
            requestId: postId(),
            baseHash: snap.hash,
            changes,
          });
        };
        return { scope, snapshot, record };
      };

      let issueNum = 50;
      const newIssue = async (title) => {
        const id = postId();
        await db.insert(threads).values({
          id,
          isPrivate: false,
          rootId: id,
          path: [],
          authorId: a.id,
          channelId,
          body: title,
        });
        await db.insert(projectIssues).values({
          threadId: id,
          projectId,
          number: ++issueNum,
          title,
          branch: `flow-${issueNum}`,
        });
        return id;
      };

      const columnsOf = async (table) =>
        Array.from(
          await pg`select attname as name, format_type(atttypid,atttypmod) as type, attnotnull as notnull, pg_get_expr(adbin,adrelid) as def
            from pg_attribute left join pg_attrdef on adrelid=attrelid and adnum=attnum
            where attrelid=${`public.${table}`}::regclass and attnum>0 and not attisdropped order by attnum`,
          (r) => ({
            name: r.name,
            type: r.type,
            notnull: r.notnull,
            def: r.def,
          }),
        );

      const indexesOf = async (table) =>
        Array.from(
          await pg`select idx.relname as name,
            array(select a.attname::text from unnest(i.indkey) with ordinality k(n,ord)
              join pg_attribute a on a.attrelid=i.indrelid and a.attnum=k.n order by k.ord) as cols
            from pg_index i join pg_class idx on idx.oid=i.indexrelid
            where i.indrelid=${`public.${table}`}::regclass and not i.indisprimary
              and not exists(select from pg_constraint k where k.conindid=idx.oid)
            order by idx.relname`,
          (r) => ({ name: r.name, cols: r.cols }),
        );

      const rowsOf = async (table) =>
        Array.from(
          await pg.unsafe(`select * from public.${table} order by id`),
        );

      const historyList = async () =>
        (await invoke(b, "dataHistory.list", { rdb })).items;

      const openPull = async (issueId, title, changes) => {
        const pullId = postId();
        await invoke(a, "thread.create", {
          id: pullId,
          parentThreadId: issueId,
          body: title,
          pull_request: {
            draft: false,
            title,
            data_changes: changes,
          },
        });
        return pullId;
      };

      const approve = (pullId, version = 1, who = b) =>
        invoke(who, "thread.create", {
          id: postId(),
          parentThreadId: pullId,
          body: "Approved",
          review: { data_version: version, verdict: "approve" },
        });

      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c.unsafe(`
          create table public.customers (id bigint primary key, name text not null);
          insert into public.customers values (7, 'Acme'), (8, 'Beta');
          create table public.other_holder (id bigint primary key, tag text);
        `);
      });
      await track("public", "customers");
      await track("public", "other_holder");

      // =====================================================================
      // T1: Full combined Issue PR:
      // index.drop (orig) -> addColumn (NN+DEF, UNIQUE, user FK, product FK)
      // -> UI row.beginEdit/row.update/row.delete/row.insert + SQL UPDATE
      // -> index.drop (2nd orig) + recreate dropped name on new column
      // -> ephemeral index.create + index.drop(null OID)
      // -> B Diff / checkData / Approve / Merge -> verify PG & History
      // =====================================================================
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c.unsafe(`
          create table public.t1_orders (
            id bigint primary key,
            label text not null,
            tier text not null
          );
          insert into public.t1_orders values
            (1, 'one', 'basic'),
            (2, 'two', 'pro'),
            (3, 'three', 'std');
          create index t1_orders_label_idx on public.t1_orders using btree (label);
          create index t1_orders_tier_idx on public.t1_orders using btree (tier);
        `);
      });
      await track("public", "t1_orders");

      const devA1 = makeDevice(a, deviceA, branch);
      const beforeHist1 = (await historyList()).length;

      // 1. Drop original ordinary index
      await devA1.record(
        (
          await invoke(a, "index.drop", {
            rdb,
            branch,
            local_changes: (await devA1.snapshot()).changes,
            schema: "public",
            table: "t1_orders",
            index: "t1_orders_label_idx",
          })
        ).changes,
      );

      // 2. Add constrained columns: NOT NULL+DEFAULT, UNIQUE, user FK, product FK
      for (const addColumn of [
        {
          name: "status",
          type: "text",
          nullable: false,
          defaultValue: "'new'",
        },
        { name: "code", type: "text", nullable: true, unique: true },
        {
          name: "customer_id",
          type: "bigint",
          nullable: true,
          references: {
            schema: "public",
            table: "customers",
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
        await devA1.record(
          (
            await invoke(a, "table.alter", {
              rdb,
              branch,
              local_changes: (await devA1.snapshot()).changes,
              schema: "public",
              table: "t1_orders",
              addColumn,
            })
          ).changes,
        );
      }

      // 3. UI path: table.rows(includeEditSource) -> row.beginEdit -> row.update & row.delete & row.insert
      const page1 = await invoke(a, "table.rows", {
        rdb,
        branch,
        local_changes: (await devA1.snapshot()).changes,
        schema: "public",
        table: "t1_orders",
        includeEditSource: true,
      });
      assert.equal(page1.rows.length, 3);
      assert.equal(page1.rows[0].values.status, "new");
      assert.ok(page1.rows[0].editStamp);

      const began1 = await invoke(a, "row.beginEdit", {
        rdb,
        branch,
        local_changes: (await devA1.snapshot()).changes,
        schema: "public",
        table: "t1_orders",
        relationOid: page1.relationOid,
        row_key: page1.rows[0].rowKey,
        editStamp: page1.rows[0].editStamp,
      });
      assert.equal(began1.before.status.text, "new");
      await devA1.record(
        (
          await invoke(a, "row.update", {
            rdb,
            branch,
            local_changes: (await devA1.snapshot()).changes,
            schema: "public",
            table: "t1_orders",
            relationOid: page1.relationOid,
            row_key: page1.rows[0].rowKey,
            originalRowId: began1.originalRowId,
            before: began1.before,
            values: { label: "one-ui", status: "shipped", code: "A1" },
          })
        ).changes,
      );

      // Delete row id=3 via UI path
      const page1b = await invoke(a, "table.rows", {
        rdb,
        branch,
        local_changes: (await devA1.snapshot()).changes,
        schema: "public",
        table: "t1_orders",
        includeEditSource: true,
      });
      const row3 = page1b.rows.find((r) => r.values.id === "3");
      const began3 = await invoke(a, "row.beginEdit", {
        rdb,
        branch,
        local_changes: (await devA1.snapshot()).changes,
        schema: "public",
        table: "t1_orders",
        relationOid: page1b.relationOid,
        row_key: row3.rowKey,
        editStamp: row3.editStamp,
      });
      await devA1.record(
        (
          await invoke(a, "row.delete", {
            rdb,
            branch,
            local_changes: (await devA1.snapshot()).changes,
            schema: "public",
            table: "t1_orders",
            relationOid: page1b.relationOid,
            row_key: row3.rowKey,
            originalRowId: began3.originalRowId,
            before: began3.before,
          })
        ).changes,
      );

      // Insert row id=4 via UI path
      await devA1.record(
        (
          await invoke(a, "row.insert", {
            rdb,
            branch,
            local_changes: (await devA1.snapshot()).changes,
            schema: "public",
            table: "t1_orders",
            values: {
              id: "4",
              label: "four",
              tier: "ent",
              status: "queued",
              code: "D4",
              customer_id: "8",
              owner_id: a.id,
            },
          })
        ).changes,
      );

      // 4. SQL UPDATE path on existing row id=2 (with FK + product FK + UNIQUE + NN+DEF)
      await devA1.record(
        (
          await invoke(a, "data.execute", {
            rdb,
            branch,
            local_changes: (await devA1.snapshot()).changes,
            sql: `update public.t1_orders set status = 'paid', code = 'B2', customer_id = 7, owner_id = '${a.id}' where id = 2`,
            query_id: postId(),
          })
        ).changes,
      );

      // 5. Post-row stacked index ops: drop 2nd original index, recreate dropped name on new column, create & drop ephemeral index
      await devA1.record(
        (
          await invoke(a, "index.drop", {
            rdb,
            branch,
            local_changes: (await devA1.snapshot()).changes,
            schema: "public",
            table: "t1_orders",
            index: "t1_orders_tier_idx",
          })
        ).changes,
      );
      await devA1.record(
        (
          await invoke(a, "index.create", {
            rdb,
            branch,
            local_changes: (await devA1.snapshot()).changes,
            schema: "public",
            table: "t1_orders",
            index: "t1_orders_label_idx",
            columns: ["status", "label"],
          })
        ).changes,
      );
      await devA1.record(
        (
          await invoke(a, "index.create", {
            rdb,
            branch,
            local_changes: (await devA1.snapshot()).changes,
            schema: "public",
            table: "t1_orders",
            index: "t1_orders_tmp_idx",
            columns: ["code"],
          })
        ).changes,
      );
      await devA1.record(
        (
          await invoke(a, "index.drop", {
            rdb,
            branch,
            local_changes: (await devA1.snapshot()).changes,
            schema: "public",
            table: "t1_orders",
            index: "t1_orders_tmp_idx",
          })
        ).changes,
      );

      const snap1 = await devA1.snapshot();
      const pr1 = await openPull(branch, "T1 combined PR", snap1.changes);

      // Member B inspects Diff & checkData before approval
      const diff1 = await invoke(b, "pullRequest.getDataChanges", {
        pullRequestId: pr1,
        includeReviewState: true,
        includeConflicts: true,
      });
      assert.equal(diff1.mergeBlock?.code, "review_required");
      assert.equal(diff1.databases[0].targets[0].conflictCount, 0);
      const dataDiff1 = await invoke(b, "dataDiff.get", {
        pullRequestId: pr1,
        rdb,
        schema: "public",
        table: "t1_orders",
        includeConflicts: true,
        includeColumnAdds: true,
        includeTableIndexes: true,
      });
      assert.equal(dataDiff1.conflicts?.length ?? 0, 0);
      assert.equal(dataDiff1.changes.length, snap1.changes.length);
      const check1 = await invoke(b, "pullRequest.checkData", {
        pullRequestId: pr1,
      });
      assert.equal(check1.databases[0].targets[0].conflictCount, 0);

      // Original untouched before merge
      assert.deepEqual(await indexesOf("t1_orders"), [
        { name: "t1_orders_label_idx", cols: ["label"] },
        { name: "t1_orders_tier_idx", cols: ["tier"] },
      ]);

      await approve(pr1, 1, b);
      const diff1AfterApprove = await invoke(b, "pullRequest.getDataChanges", {
        pullRequestId: pr1,
        includeReviewState: true,
        includeConflicts: true,
      });
      assert.equal(diff1AfterApprove.mergeBlock, null);
      assert.equal(diff1AfterApprove.reviewState?.mergeAllowed, true);
      const merged1 = await invoke(b, "pullRequest.merge", {
        pullRequestId: pr1,
        expectedDataVersion: 1,
      });
      assert.equal(merged1.state, "merged");

      // Verify PG columns/defaults, rows, indexes, and History
      const cols1 = await columnsOf("t1_orders");
      assert.deepEqual(
        cols1.map((c) => c.name),
        ["id", "label", "tier", "status", "code", "customer_id", "owner_id"],
      );
      const statusCol1 = cols1.find((c) => c.name === "status");
      assert.equal(statusCol1.notnull, true);
      assert.equal(statusCol1.def, "'new'::text");
      assert.deepEqual(await indexesOf("t1_orders"), [
        { name: "t1_orders_label_idx", cols: ["status", "label"] },
      ]);
      const rows1 = await rowsOf("t1_orders");
      assert.equal(rows1.length, 3);
      assert.deepEqual(
        rows1.map((r) => ({
          id: Number(r.id),
          label: r.label,
          status: r.status,
          code: r.code,
          customer_id: r.customer_id === null ? null : Number(r.customer_id),
          owner_id: r.owner_id,
        })),
        [
          {
            id: 1,
            label: "one-ui",
            status: "shipped",
            code: "A1",
            customer_id: null,
            owner_id: null,
          },
          {
            id: 2,
            label: "two",
            status: "paid",
            code: "B2",
            customer_id: 7,
            owner_id: a.id,
          },
          {
            id: 4,
            label: "four",
            status: "queued",
            code: "D4",
            customer_id: 8,
            owner_id: a.id,
          },
        ],
      );
      const hist1 = await historyList();
      assert.equal(hist1.length, beforeHist1 + 1);
      assert.equal(hist1[0].pullRequest?.id, pr1);
      const hist1Detail = await invoke(b, "dataHistory.get", {
        rdb,
        id: hist1[0].id,
      });
      assert.equal(hist1Detail.changes.length, snap1.changes.length);

      // =====================================================================
      // T2: Order variants, folding, concurrent non-conflicting col, PR v1->v2
      // =====================================================================
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c.unsafe(`
          create table public.t2_fold (
            id bigint primary key,
            label text not null,
            memo text not null
          );
          insert into public.t2_fold values (1, 'one', 'm1'), (2, 'two', 'm2');
          create index t2_fold_label_idx on public.t2_fold using btree (label);
        `);
      });
      await track("public", "t2_fold");

      const issue2 = await newIssue("T2 fold and v1->v2");
      const devA2 = makeDevice(a, deviceA, issue2);
      const beforeHist2 = (await historyList()).length;

      // Update label first, then drop index, then add constrained column, then update new column on same row (folded!)
      await devA2.record(
        (
          await invoke(a, "data.execute", {
            rdb,
            branch: issue2,
            local_changes: (await devA2.snapshot()).changes,
            sql: "update public.t2_fold set label = 'one-a' where id = 1",
            query_id: postId(),
          })
        ).changes,
      );
      await devA2.record(
        (
          await invoke(a, "index.drop", {
            rdb,
            branch: issue2,
            local_changes: (await devA2.snapshot()).changes,
            schema: "public",
            table: "t2_fold",
            index: "t2_fold_label_idx",
          })
        ).changes,
      );
      await devA2.record(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: issue2,
            local_changes: (await devA2.snapshot()).changes,
            schema: "public",
            table: "t2_fold",
            addColumn: {
              name: "status",
              type: "text",
              nullable: false,
              defaultValue: "'new'",
            },
          })
        ).changes,
      );
      await devA2.record(
        (
          await invoke(a, "data.execute", {
            rdb,
            branch: issue2,
            local_changes: (await devA2.snapshot()).changes,
            sql: "update public.t2_fold set status = 'ready' where id = 1",
            query_id: postId(),
          })
        ).changes,
      );

      // Upload PR v1
      const pr2 = await openPull(
        issue2,
        "T2 folded + v2",
        (await devA2.snapshot()).changes,
      );

      // Device B adds a v2 row update on id=2 and recreates index on status
      const devB2 = makeDevice(b, deviceB, issue2);
      const bExec2 = await invoke(b, "data.execute", {
        rdb,
        branch: issue2,
        local_changes: [],
        sql: "update public.t2_fold set status = 'review' where id = 2",
        query_id: postId(),
      });
      await devB2.record(bExec2.changes);
      const bIdx2 = await invoke(b, "index.create", {
        rdb,
        branch: issue2,
        local_changes: (await devB2.snapshot()).changes,
        schema: "public",
        table: "t2_fold",
        index: "t2_fold_status_idx",
        columns: ["status"],
      });
      await devB2.record(bIdx2.changes);

      const added2 = await invoke(b, "pullRequest.addDataChanges", {
        pullRequestId: pr2,
        issueId: issue2,
        requestId: postId(),
        expectedDataVersion: 1,
        dataChanges: (await devB2.snapshot()).changes,
      });
      assert.equal(added2.dataVersion, 2);

      // Concurrent non-conflicting edit on Original (memo column, DR-13)
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c`update public.t2_fold set memo = 'm1-concurrent' where id = 1`;
      });

      const check2 = await invoke(b, "pullRequest.checkData", {
        pullRequestId: pr2,
      });
      assert.equal(check2.databases[0].targets[0].conflictCount, 0);
      await approve(pr2, 2, b);
      const merged2 = await invoke(b, "pullRequest.merge", {
        pullRequestId: pr2,
        expectedDataVersion: 2,
      });
      assert.equal(merged2.state, "merged");

      assert.deepEqual(await indexesOf("t2_fold"), [
        { name: "t2_fold_status_idx", cols: ["status"] },
      ]);
      assert.deepEqual(
        (await rowsOf("t2_fold")).map((r) => ({
          id: Number(r.id),
          label: r.label,
          memo: r.memo,
          status: r.status,
        })),
        [
          { id: 1, label: "one-a", memo: "m1-concurrent", status: "ready" },
          { id: 2, label: "two", memo: "m2", status: "review" },
        ],
      );
      assert.equal((await historyList()).length, beforeHist2 + 1);

      // =====================================================================
      // T3: Concurrent Original conflicts -> ZERO partial application
      // =====================================================================
      const runConflictCase = async (
        name,
        setupSql,
        buildChanges,
        mutateOriginal,
        expectedConflictKind,
      ) => {
        await pg.begin(async (c) => {
          await c`set local role ws_sql_writer`;
          await c.unsafe(setupSql);
        });
        await track("public", name);
        const issueId = await newIssue(`Conflict ${name}`);
        const dev = makeDevice(a, deviceA, issueId);
        await buildChanges(dev, issueId);
        const prId = await openPull(
          issueId,
          `Conflict ${name}`,
          (await dev.snapshot()).changes,
        );
        await approve(prId, 1, b);

        // Mutate original concurrently after approval
        await mutateOriginal();

        const colsBefore = await columnsOf(name);
        const idxsBefore = await indexesOf(name);
        const rowsBefore = await rowsOf(name);
        const histBefore = (await historyList()).length;

        const diff = await invoke(b, "pullRequest.getDataChanges", {
          pullRequestId: prId,
          includeReviewState: true,
          includeConflicts: true,
        });
        assert.equal(diff.mergeBlock?.code, "conflicts");
        assert.ok(diff.databases[0].targets[0].conflictCount >= 1);
        if (expectedConflictKind) {
          const tableDiff = await invoke(b, "dataDiff.get", {
            pullRequestId: prId,
            rdb,
            schema: "public",
            table: name,
            includeConflicts: true,
            includeColumnAdds: true,
            includeTableIndexes: true,
          });
          assert.ok(
            tableDiff.conflicts?.some((c) => c.kind === expectedConflictKind),
            `Expected conflict kind ${expectedConflictKind}, got ${JSON.stringify(tableDiff.conflicts)}`,
          );
        }

        await assert.rejects(
          () =>
            invoke(b, "pullRequest.merge", {
              pullRequestId: prId,
              expectedDataVersion: 1,
            }),
          (err) => err.code === "not_mergeable" && err.status === 409,
        );

        // Assert zero partial application
        assert.deepEqual(await columnsOf(name), colsBefore);
        assert.deepEqual(await indexesOf(name), idxsBefore);
        assert.deepEqual(await rowsOf(name), rowsBefore);
        assert.equal((await historyList()).length, histBefore);
      };

      // C1: Concurrent row update conflict
      await runConflictCase(
        "c1_row",
        `create table public.c1_row (id bigint primary key, label text not null);
         insert into public.c1_row values (1, 'one'), (2, 'two');
         create index c1_row_label_idx on public.c1_row using btree (label);`,
        async (dev, issueId) => {
          await dev.record(
            (
              await invoke(a, "index.drop", {
                rdb,
                branch: issueId,
                local_changes: [],
                schema: "public",
                table: "c1_row",
                index: "c1_row_label_idx",
              })
            ).changes,
          );
          await dev.record(
            (
              await invoke(a, "table.alter", {
                rdb,
                branch: issueId,
                local_changes: (await dev.snapshot()).changes,
                schema: "public",
                table: "c1_row",
                addColumn: {
                  name: "status",
                  type: "text",
                  nullable: false,
                  defaultValue: "'new'",
                },
              })
            ).changes,
          );
          await dev.record(
            (
              await invoke(a, "data.execute", {
                rdb,
                branch: issueId,
                local_changes: (await dev.snapshot()).changes,
                sql: "update public.c1_row set label = 'one-pr', status = 'paid' where id = 1",
                query_id: postId(),
              })
            ).changes,
          );
        },
        async () => {
          await pg.begin(async (c) => {
            await c`set local role ws_sql_writer`;
            await c`update public.c1_row set label = 'one-original' where id = 1`;
          });
        },
        "update_update",
      );

      // C2: Original index dropped & recreated (OID changed)
      await runConflictCase(
        "c2_idx_oid",
        `create table public.c2_idx_oid (id bigint primary key, label text not null);
         insert into public.c2_idx_oid values (1, 'one');
         create index c2_idx_oid_label_idx on public.c2_idx_oid using btree (label);`,
        async (dev, issueId) => {
          await dev.record(
            (
              await invoke(a, "table.alter", {
                rdb,
                branch: issueId,
                local_changes: [],
                schema: "public",
                table: "c2_idx_oid",
                addColumn: {
                  name: "status",
                  type: "text",
                  nullable: false,
                  defaultValue: "'new'",
                },
              })
            ).changes,
          );
          await dev.record(
            (
              await invoke(a, "index.drop", {
                rdb,
                branch: issueId,
                local_changes: (await dev.snapshot()).changes,
                schema: "public",
                table: "c2_idx_oid",
                index: "c2_idx_oid_label_idx",
              })
            ).changes,
          );
          await dev.record(
            (
              await invoke(a, "data.execute", {
                rdb,
                branch: issueId,
                local_changes: (await dev.snapshot()).changes,
                sql: "update public.c2_idx_oid set status = 'paid' where id = 1",
                query_id: postId(),
              })
            ).changes,
          );
        },
        async () => {
          await pg.begin(async (c) => {
            await c`set local role ws_sql_writer`;
            await c.unsafe(`
              drop index public.c2_idx_oid_label_idx;
              create index c2_idx_oid_label_idx on public.c2_idx_oid using btree (label);
            `);
          });
        },
      );

      // C3: FK parent deleted before merge
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c.unsafe(`
          create table public.c3_parents (id bigint primary key);
          insert into public.c3_parents values (99);
        `);
      });
      await track("public", "c3_parents");
      await runConflictCase(
        "c3_fk",
        `create table public.c3_fk (id bigint primary key, label text not null);
         insert into public.c3_fk values (1, 'one');
         create index c3_fk_label_idx on public.c3_fk using btree (label);`,
        async (dev, issueId) => {
          await dev.record(
            (
              await invoke(a, "index.drop", {
                rdb,
                branch: issueId,
                local_changes: [],
                schema: "public",
                table: "c3_fk",
                index: "c3_fk_label_idx",
              })
            ).changes,
          );
          await dev.record(
            (
              await invoke(a, "table.alter", {
                rdb,
                branch: issueId,
                local_changes: (await dev.snapshot()).changes,
                schema: "public",
                table: "c3_fk",
                addColumn: {
                  name: "parent_id",
                  type: "bigint",
                  nullable: true,
                  references: {
                    schema: "public",
                    table: "c3_parents",
                    column: "id",
                    onDelete: "RESTRICT",
                  },
                },
              })
            ).changes,
          );
          await dev.record(
            (
              await invoke(a, "data.execute", {
                rdb,
                branch: issueId,
                local_changes: (await dev.snapshot()).changes,
                sql: "update public.c3_fk set parent_id = 99 where id = 1",
                query_id: postId(),
              })
            ).changes,
          );
        },
        async () => {
          await pg.begin(async (c) => {
            await c`set local role ws_sql_writer`;
            await c`delete from public.c3_parents where id = 99`;
          });
        },
        "constraint",
      );

      // C4: Late index.create name collision rolls back step 1 index.drop + step 2 addColumn + step 3 row.update
      await runConflictCase(
        "c4_late_idx",
        `create table public.c4_late_idx (id bigint primary key, label text not null);
         insert into public.c4_late_idx values (1, 'one');
         create index c4_late_idx_label_idx on public.c4_late_idx using btree (label);`,
        async (dev, issueId) => {
          await dev.record(
            (
              await invoke(a, "index.drop", {
                rdb,
                branch: issueId,
                local_changes: [],
                schema: "public",
                table: "c4_late_idx",
                index: "c4_late_idx_label_idx",
              })
            ).changes,
          );
          await dev.record(
            (
              await invoke(a, "table.alter", {
                rdb,
                branch: issueId,
                local_changes: (await dev.snapshot()).changes,
                schema: "public",
                table: "c4_late_idx",
                addColumn: {
                  name: "status",
                  type: "text",
                  nullable: false,
                  defaultValue: "'new'",
                },
              })
            ).changes,
          );
          await dev.record(
            (
              await invoke(a, "data.execute", {
                rdb,
                branch: issueId,
                local_changes: (await dev.snapshot()).changes,
                sql: "update public.c4_late_idx set status = 'paid' where id = 1",
                query_id: postId(),
              })
            ).changes,
          );
          await dev.record(
            (
              await invoke(a, "index.create", {
                rdb,
                branch: issueId,
                local_changes: (await dev.snapshot()).changes,
                schema: "public",
                table: "c4_late_idx",
                index: "shared_c4_conflict_idx",
                columns: ["status"],
              })
            ).changes,
          );
        },
        async () => {
          await pg.begin(async (c) => {
            await c`set local role ws_sql_writer`;
            await c`create index shared_c4_conflict_idx on public.other_holder using btree (tag)`;
          });
        },
      );

      // C5: Deleted & reinserted same-key row (identity_unverified) rolls back index.drop + addColumn
      await runConflictCase(
        "c5_reinsert",
        `create table public.c5_reinsert (id bigint primary key, label text not null);
         insert into public.c5_reinsert values (1, 'one');
         create index c5_reinsert_label_idx on public.c5_reinsert using btree (label);`,
        async (dev, issueId) => {
          await dev.record(
            (
              await invoke(a, "index.drop", {
                rdb,
                branch: issueId,
                local_changes: [],
                schema: "public",
                table: "c5_reinsert",
                index: "c5_reinsert_label_idx",
              })
            ).changes,
          );
          await dev.record(
            (
              await invoke(a, "table.alter", {
                rdb,
                branch: issueId,
                local_changes: (await dev.snapshot()).changes,
                schema: "public",
                table: "c5_reinsert",
                addColumn: {
                  name: "status",
                  type: "text",
                  nullable: false,
                  defaultValue: "'new'",
                },
              })
            ).changes,
          );
          await dev.record(
            (
              await invoke(a, "data.execute", {
                rdb,
                branch: issueId,
                local_changes: (await dev.snapshot()).changes,
                sql: "update public.c5_reinsert set status = 'paid' where id = 1",
                query_id: postId(),
              })
            ).changes,
          );
        },
        async () => {
          await pg.begin(async (c) => {
            await c`set local role ws_sql_writer`;
            await c`delete from public.c5_reinsert where id = 1`;
            await c`insert into public.c5_reinsert values (1, 'one')`;
          });
        },
        "identity_unverified",
      );

      // =====================================================================
      // T4: Original (require_review: false) — Apply, Idempotent Retry,
      //     Conflict Rollback + Retry (external collision & row conflict)
      // =====================================================================
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });

      // D1: Combined Original apply + idempotent retry
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c.unsafe(`
          create table public.d1_orig (id bigint primary key, label text not null);
          insert into public.d1_orig values (1, 'one'), (2, 'two');
          create index d1_orig_label_idx on public.d1_orig using btree (label);
        `);
      });
      await track("public", "d1_orig");

      const devOrig = makeDevice(a, deviceA, "original");
      const beforeHistD1 = (await historyList()).length;

      await devOrig.record(
        (
          await invoke(a, "index.drop", {
            rdb,
            branch: "original",
            local_changes: (await devOrig.snapshot()).changes,
            schema: "public",
            table: "d1_orig",
            index: "d1_orig_label_idx",
          })
        ).changes,
      );
      await devOrig.record(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: "original",
            local_changes: (await devOrig.snapshot()).changes,
            schema: "public",
            table: "d1_orig",
            addColumn: {
              name: "status",
              type: "text",
              nullable: false,
              defaultValue: "'new'",
            },
          })
        ).changes,
      );
      await devOrig.record(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: "original",
            local_changes: (await devOrig.snapshot()).changes,
            schema: "public",
            table: "d1_orig",
            addColumn: {
              name: "code",
              type: "text",
              nullable: true,
              unique: true,
            },
          })
        ).changes,
      );
      const origPage1 = await invoke(a, "table.rows", {
        rdb,
        branch: "original",
        local_changes: (await devOrig.snapshot()).changes,
        schema: "public",
        table: "d1_orig",
        includeEditSource: true,
      });
      const origBegan = await invoke(a, "row.beginEdit", {
        rdb,
        branch: "original",
        local_changes: (await devOrig.snapshot()).changes,
        schema: "public",
        table: "d1_orig",
        relationOid: origPage1.relationOid,
        row_key: origPage1.rows[0].rowKey,
        editStamp: origPage1.rows[0].editStamp,
      });
      await devOrig.record(
        (
          await invoke(a, "row.update", {
            rdb,
            branch: "original",
            local_changes: (await devOrig.snapshot()).changes,
            schema: "public",
            table: "d1_orig",
            relationOid: origPage1.relationOid,
            row_key: origPage1.rows[0].rowKey,
            originalRowId: origBegan.originalRowId,
            before: origBegan.before,
            values: { label: "one-orig", status: "done", code: "C1" },
          })
        ).changes,
      );
      await devOrig.record(
        (
          await invoke(a, "data.execute", {
            rdb,
            branch: "original",
            local_changes: (await devOrig.snapshot()).changes,
            sql: "update public.d1_orig set code = 'C2' where id = 2",
            query_id: postId(),
          })
        ).changes,
      );
      await devOrig.record(
        (
          await invoke(a, "row.insert", {
            rdb,
            branch: "original",
            local_changes: (await devOrig.snapshot()).changes,
            schema: "public",
            table: "d1_orig",
            values: { id: "3", label: "three", status: "queued", code: "C3" },
          })
        ).changes,
      );
      await devOrig.record(
        (
          await invoke(a, "index.create", {
            rdb,
            branch: "original",
            local_changes: (await devOrig.snapshot()).changes,
            schema: "public",
            table: "d1_orig",
            index: "d1_orig_label_idx",
            columns: ["status"],
          })
        ).changes,
      );

      const d1Changes = (await devOrig.snapshot()).changes;
      const reqIdD1 = postId();
      const appliedD1 = await invoke(a, "data.apply", {
        rdb,
        requestId: reqIdD1,
        dataChanges: d1Changes,
      });
      assert.equal(appliedD1.state, "applied");

      // Idempotent retry with same requestId
      const retrySameD1 = await invoke(a, "data.apply", {
        rdb,
        requestId: reqIdD1,
        dataChanges: d1Changes,
      });
      assert.equal(retrySameD1.state, "applied");
      assert.equal(retrySameD1.history.id, appliedD1.history.id);

      // Clear local changes after apply
      await deviceA.command("local.data.discard", {
        ...devOrig.scope,
        requestId: postId(),
        baseHash: (await devOrig.snapshot()).hash,
        changes: d1Changes.map(({ id, version }) => ({ id, version })),
      });

      assert.deepEqual(await indexesOf("d1_orig"), [
        { name: "d1_orig_label_idx", cols: ["status"] },
      ]);
      assert.deepEqual(
        (await rowsOf("d1_orig")).map((r) => ({
          id: Number(r.id),
          label: r.label,
          status: r.status,
          code: r.code,
        })),
        [
          { id: 1, label: "one-orig", status: "done", code: "C1" },
          { id: 2, label: "two", status: "new", code: "C2" },
          { id: 3, label: "three", status: "queued", code: "C3" },
        ],
      );
      assert.equal((await historyList()).length, beforeHistD1 + 1);

      // D2a: Original apply fails on late external index collision -> zero partial application -> clear & retry with new requestId
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c.unsafe(`
          create table public.d2_retry (id bigint primary key, label text not null);
          insert into public.d2_retry values (1, 'one'), (2, 'two');
          create index d2_retry_label_idx on public.d2_retry using btree (label);
        `);
      });
      await track("public", "d2_retry");
      const beforeHistD2a = (await historyList()).length;

      await devOrig.record(
        (
          await invoke(a, "index.drop", {
            rdb,
            branch: "original",
            local_changes: (await devOrig.snapshot()).changes,
            schema: "public",
            table: "d2_retry",
            index: "d2_retry_label_idx",
          })
        ).changes,
      );
      await devOrig.record(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: "original",
            local_changes: (await devOrig.snapshot()).changes,
            schema: "public",
            table: "d2_retry",
            addColumn: {
              name: "status",
              type: "text",
              nullable: false,
              defaultValue: "'new'",
            },
          })
        ).changes,
      );
      await devOrig.record(
        (
          await invoke(a, "data.execute", {
            rdb,
            branch: "original",
            local_changes: (await devOrig.snapshot()).changes,
            sql: "update public.d2_retry set status = 'paid' where id = 1",
            query_id: postId(),
          })
        ).changes,
      );
      await devOrig.record(
        (
          await invoke(a, "index.create", {
            rdb,
            branch: "original",
            local_changes: (await devOrig.snapshot()).changes,
            schema: "public",
            table: "d2_retry",
            index: "d2_shared_retry_idx",
            columns: ["status"],
          })
        ).changes,
      );
      const d2aChanges = (await devOrig.snapshot()).changes;

      // Inject external collision
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c`create index d2_shared_retry_idx on public.other_holder using btree (tag)`;
      });
      const conflictD2a = await invoke(a, "data.apply", {
        rdb,
        requestId: postId(),
        dataChanges: d2aChanges,
      });
      assert.equal(conflictD2a.state, "conflicts");
      // Zero partial application: original index still exists, status column not added, history unchanged
      assert.deepEqual(await indexesOf("d2_retry"), [
        { name: "d2_retry_label_idx", cols: ["label"] },
      ]);
      assert.deepEqual(
        (await columnsOf("d2_retry")).map((c) => c.name),
        ["id", "label"],
      );
      assert.equal((await historyList()).length, beforeHistD2a);

      // Clear collision and retry with new requestId
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c`drop index public.d2_shared_retry_idx`;
      });
      const retriedD2a = await invoke(a, "data.apply", {
        rdb,
        requestId: postId(),
        dataChanges: d2aChanges,
      });
      assert.equal(retriedD2a.state, "applied");
      assert.deepEqual(await indexesOf("d2_retry"), [
        { name: "d2_shared_retry_idx", cols: ["status"] },
      ]);
      assert.deepEqual(
        (await rowsOf("d2_retry")).map((r) => ({
          id: Number(r.id),
          status: r.status,
        })),
        [
          { id: 1, status: "paid" },
          { id: 2, status: "new" },
        ],
      );
      assert.equal((await historyList()).length, beforeHistD2a + 1);

      await deviceA.command("local.data.discard", {
        ...devOrig.scope,
        requestId: postId(),
        baseHash: (await devOrig.snapshot()).hash,
        changes: d2aChanges.map(({ id, version }) => ({ id, version })),
      });

      // D2b: Original apply concurrent row conflict -> rollback -> getApplyConflict classification -> rebase & retry
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c.unsafe(`
          create table public.d2_row_conflict (id bigint primary key, label text not null);
          insert into public.d2_row_conflict values (1, 'one'), (2, 'two');
          create index d2_rc_label_idx on public.d2_row_conflict using btree (label);
        `);
      });
      await track("public", "d2_row_conflict");
      const beforeHistD2b = (await historyList()).length;

      await devOrig.record(
        (
          await invoke(a, "index.drop", {
            rdb,
            branch: "original",
            local_changes: (await devOrig.snapshot()).changes,
            schema: "public",
            table: "d2_row_conflict",
            index: "d2_rc_label_idx",
          })
        ).changes,
      );
      await devOrig.record(
        (
          await invoke(a, "table.alter", {
            rdb,
            branch: "original",
            local_changes: (await devOrig.snapshot()).changes,
            schema: "public",
            table: "d2_row_conflict",
            addColumn: {
              name: "status",
              type: "text",
              nullable: false,
              defaultValue: "'new'",
            },
          })
        ).changes,
      );
      await devOrig.record(
        (
          await invoke(a, "data.execute", {
            rdb,
            branch: "original",
            local_changes: (await devOrig.snapshot()).changes,
            sql: "update public.d2_row_conflict set label = 'one-mine', status = 'paid' where id = 1",
            query_id: postId(),
          })
        ).changes,
      );
      const d2bChanges = (await devOrig.snapshot()).changes;
      const rowUpdD2b = d2bChanges.find((c) => c.op === "update");

      // Concurrent Original row edit
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c`update public.d2_row_conflict set label = 'one-other' where id = 1`;
      });

      const conflictReqId = postId();
      const conflictD2b = await invoke(a, "data.apply", {
        rdb,
        requestId: conflictReqId,
        dataChanges: d2bChanges,
      });
      assert.equal(conflictD2b.state, "conflicts");
      assert.equal(conflictD2b.conflicts[0].id, rowUpdD2b.id);
      // Zero partial application
      assert.deepEqual(await indexesOf("d2_row_conflict"), [
        { name: "d2_rc_label_idx", cols: ["label"] },
      ]);
      assert.deepEqual(
        (await columnsOf("d2_row_conflict")).map((c) => c.name),
        ["id", "label"],
      );
      assert.equal((await historyList()).length, beforeHistD2b);

      // Inspect conflict classification (must be update_update, not unclassified)
      const detailD2b = await invoke(a, "data.getApplyConflict", {
        rdb,
        requestId: conflictReqId,
        changeId: rowUpdD2b.id,
        dataChanges: d2bChanges,
      });
      assert.equal(detailD2b.kind, "update_update");
      assert.ok(detailD2b.choices.includes("keep_mine"));
      assert.equal(detailD2b.columns[0].name, "label");
      assert.equal(detailD2b.columns[0].current.text, "one-other");

      // Rebase before.label to current ('one-other') and retry with new requestId
      const rebasedD2b = d2bChanges.map((c) =>
        c.id === rowUpdD2b.id
          ? {
              ...c,
              version: c.version + 1,
              before: {
                ...c.before,
                label: detailD2b.columns[0].current,
              },
            }
          : c,
      );
      const retriedD2b = await invoke(a, "data.apply", {
        rdb,
        requestId: postId(),
        dataChanges: rebasedD2b,
      });
      assert.equal(retriedD2b.state, "applied");
      assert.deepEqual(await indexesOf("d2_row_conflict"), []);
      assert.deepEqual(
        (await rowsOf("d2_row_conflict")).map((r) => ({
          id: Number(r.id),
          label: r.label,
          status: r.status,
        })),
        [
          { id: 1, label: "one-mine", status: "paid" },
          { id: 2, label: "two", status: "new" },
        ],
      );
      assert.equal((await historyList()).length, beforeHistD2b + 1);
    },
  );
});
