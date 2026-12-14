import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { channelMembers, threads } from "@work-system/db/schema/conversations";
import {
  projectIssues,
  projectMembers,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { postId } from "../../local/src/post-id.ts";
import { Runtime } from "../../local/src/runtime.ts";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

async function withStackFixture(t, work) {
  const dataDir = await mkdtemp(join(tmpdir(), "ws-schema-rename-device-"));
  const oldDataDir = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  let deviceA;
  let bindParams;
  t.after(async () => {
    deviceA?.close();
    if (oldDataDir === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = oldDataDir;
    await rm(dataDir, { recursive: true, force: true });
  });

  await exerciseRowPreview(
    t,
    async ({ memberId, workspaceId, serverOrigin, sessionCookie }) => {
      bindParams = {
        type: "bind",
        accountId: memberId,
        workspaceId,
        serverOrigin,
        sessionCookie,
      };
      process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dataDir;
      deviceA = new Runtime();
      await deviceA.parent(bindParams);
    },
    async ({ db, a, b, invoke, rdb, projectId, channelId }) => {
      const uuid7 = async () => postId();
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
      let issueNumber = 10;
      const createIssue = async (title) => {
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
          number: ++issueNumber,
          title,
          branch: `flow-${issueNumber}`,
        });
        return id;
      };

      const scope = (branch) => ({
        rdb,
        branch,
        expectedMemberId: a.id,
        expectedWorkspaceId: rdb,
      });
      const snap = (branch) =>
        deviceA.command("local.data.getChanges", scope(branch));
      const devA = {
        async restart() {
          deviceA.close();
          process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dataDir;
          deviceA = new Runtime();
          await deviceA.parent(bindParams);
        },
        snap,
        async local(branch) {
          return (await snap(branch)).changes;
        },
        async record(branch, changes, requestId) {
          const s = await snap(branch);
          return deviceA.command("local.data.record", {
            ...scope(branch),
            requestId: requestId ?? postId(),
            baseHash: s.hash,
            changes,
          });
        },
        async upload(branch, destination, extra = {}, targetIds) {
          const s = await snap(branch);
          const ids = targetIds ?? [
            ...new Set(s.changes.map((c) => c.targetId)),
          ];
          return deviceA.command("local.data.upload", {
            ...scope(branch),
            baseHash: s.hash,
            targetIds: ids,
            destination,
            ...extra,
          });
        },
        async applyOriginal(requestId, targetIds) {
          const s = await snap("original");
          const ids = targetIds ?? [
            ...new Set(s.changes.map((c) => c.targetId)),
          ];
          return deviceA.command("local.data.apply", {
            ...scope("original"),
            requestId: requestId ?? postId(),
            baseHash: s.hash,
            targetIds: ids,
          });
        },
        uuid7,
      };
      const approve = async (pullRequestId, data_version) =>
        invoke(b, "thread.create", {
          id: postId(),
          parentThreadId: pullRequestId,
          body: "Approved",
          review: { verdict: "approve", data_version },
        });
      const schemaExists = async (name) =>
        (
          await db.$client`select exists(select from pg_namespace where nspname=${name}) as ok`
        )[0].ok;
      const columnsOf = async (schema, table) =>
        db.$client`select a.attname::text as name, format_type(a.atttypid, a.atttypmod) as type,
          not a.attnotnull as nullable, pg_get_expr(d.adbin, d.adrelid) as def
          from pg_attribute a join pg_class c on c.oid=a.attrelid join pg_namespace n on n.oid=c.relnamespace
          left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
          where n.nspname=${schema} and c.relname=${table} and a.attnum>0 and not a.attisdropped
          order by a.attnum`;
      const indexesOf = async (schema, table) =>
        (
          await db.$client`select ix.relname::text as name
            from pg_index i join pg_class c on c.oid=i.indrelid join pg_namespace n on n.oid=c.relnamespace
            join pg_class ix on ix.oid=i.indexrelid
            where n.nspname=${schema} and c.relname=${table} and not i.indisprimary
            order by ix.relname`
        ).map((r) => r.name);
      await work({
        db,
        a,
        b,
        invoke,
        rdb,
        devA,
        uuid7,
        createIssue,
        approve,
        schemaExists,
        columnsOf,
        indexesOf,
      });
    },
    true,
  );
}

test("P-283 a7·a8: Issue + real device stacks schema.rename before and after column, index, and table rename edits through PR v1->v2, Diff, Merge, and History", async (t) => {
  await withStackFixture(
    t,
    async ({
      db,
      a,
      b,
      invoke,
      rdb,
      devA,
      createIssue,
      approve,
      schemaExists,
      columnsOf,
      indexesOf,
    }) => {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create schema s_a7`;
        await tx`create table s_a7.orders (id int primary key, title text, legacy text, tag text)`;
        await tx`insert into s_a7.orders values (1, 'Alpha', 'old_val', 't1')`;
        await tx`create index orders_orig_idx on s_a7.orders(tag)`;

        await tx`create schema s_a8`;
        await tx`create table s_a8.orders (id int primary key, title text, legacy text)`;
        await tx`insert into s_a8.orders values (1, 'Alpha', 'old_a8')`;
        await tx`create table s_a8.items (id int primary key, code text)`;
        await tx`insert into s_a8.items values (1, 'X')`;

        await tx`create schema s_tr`;
        await tx`create table s_tr.alpha (id int primary key, title text)`;
        await tx`insert into s_tr.alpha values (1, 'One')`;

        await tx`create schema s_chain`;
        await tx`create table s_chain.orders (id int primary key, title text)`;
        await tx`insert into s_chain.orders values (1, 'C1')`;

        await tx`create schema s_fk`;
        await tx`create table s_fk.parents (id int primary key)`;
        await tx`insert into s_fk.parents values (10)`;
        await tx`create table s_fk.children (id int primary key, name text)`;
        await tx`insert into s_fk.children values (1, 'kid')`;
      });

      // 1. a7: addColumn -> schema.rename -> renameColumn -> alterColumn(added) -> indexCreate -> indexDrop -> dropColumn
      {
        const issue = await createIssue("a7 full stack across schema rename");
        await devA.record(
          issue,
          (
            await invoke(a, "table.alter", {
              rdb,
              branch: issue,
              schema: "s_a7",
              table: "orders",
              local_changes: [],
              includeTargetId: true,
              addColumn: { name: "note", type: "text", defaultValue: "'hi'" },
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "schema.rename", {
              rdb,
              branch: issue,
              schema: "s_a7",
              newName: "s_a7_new",
              local_changes: await devA.local(issue),
              includeTargetId: true,
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "table.alter", {
              rdb,
              branch: issue,
              schema: "s_a7_new",
              table: "orders",
              local_changes: await devA.local(issue),
              includeTargetId: true,
              column: "title",
              newName: "label",
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "table.alter", {
              rdb,
              branch: issue,
              schema: "s_a7_new",
              table: "orders",
              local_changes: await devA.local(issue),
              includeTargetId: true,
              column: "note",
              alterColumn: { defaultValue: "'updated'", nullable: false },
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "index.create", {
              rdb,
              branch: issue,
              schema: "s_a7_new",
              table: "orders",
              index: "orders_label_note_idx",
              columns: ["label", "note"],
              local_changes: await devA.local(issue),
              includeTargetId: true,
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "index.drop", {
              rdb,
              branch: issue,
              schema: "s_a7_new",
              table: "orders",
              index: "orders_orig_idx",
              local_changes: await devA.local(issue),
              includeTargetId: true,
            })
          ).changes,
        );
        const dropCalc = (
          await invoke(a, "table.alter", {
            rdb,
            branch: issue,
            schema: "s_a7_new",
            table: "orders",
            dropColumn: "legacy",
            local_changes: await devA.local(issue),
            includeTargetId: true,
          })
        ).changes;
        assert.equal(dropCalc[0].schemaName, "s_a7_new");
        assert.equal(dropCalc[0].keptValues.kind, "rows");
        assert.equal(dropCalc[0].keptValues.rows[0].schemaName, "s_a7_new");
        await devA.record(issue, dropCalc);

        // Device restart persistence + single table targetId across schema rename.
        await devA.restart();
        const persisted = await devA.local(issue);
        assert.equal(persisted.length, 7);
        const tableTargets = new Set(
          persisted
            .filter((c) => c.targetKind === "table")
            .map((c) => c.targetId),
        );
        assert.equal(tableTargets.size, 1);

        // Row preview on s_a7_new.orders (A local) preserves c4 schema_rename_pending.
        const previewA = await invoke(a, "table.rows", {
          rdb,
          branch: issue,
          schema: "s_a7_new",
          table: "orders",
          local_changes: persisted,
          includeEditSource: true,
        });
        assert.deepEqual(
          previewA.rows.map((r) => r.values),
          [{ id: "1", label: "Alpha", tag: "t1", note: "hi" }],
        );
        assert.equal(previewA.branch_row_editing, "schema_rename_pending");
        assert.equal(previewA.relationOid, undefined);
        assert.equal(previewA.rows[0].editStamp, undefined);

        // Old schema address returns 404.
        await assert.rejects(
          invoke(a, "table.rows", {
            rdb,
            branch: issue,
            schema: "s_a7",
            table: "orders",
            local_changes: persisted,
          }),
          { code: "not_found", status: 404 },
        );

        // Upload, B Diff (spans s_a7 and s_a7_new), checkData, approve, merge.
        const pr = await devA.upload(issue, "create_pull_request", {
          title: "a7 schema rename stack",
          body: "a7",
          draft: false,
        });
        const diffOldAddr = await invoke(b, "dataDiff.get", {
          pullRequestId: pr.requestId,
          rdb,
          schema: "s_a7",
          table: "orders",
          includeColumnAdds: true,
          includeColumnAlterations: true,
          includeRenames: true,
          includeTableIndexes: true,
          includeColumnDrops: true,
        });
        assert.equal(diffOldAddr.changes.length, 6);
        const diffNewAddr = await invoke(b, "dataDiff.get", {
          pullRequestId: pr.requestId,
          rdb,
          schema: "s_a7_new",
          table: "orders",
          includeColumnAdds: true,
          includeColumnAlterations: true,
          includeRenames: true,
          includeTableIndexes: true,
          includeColumnDrops: true,
        });
        assert.equal(diffNewAddr.changes.length, 6);

        const checkedBeforeApprove = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pr.requestId,
        });
        assert.deepEqual(checkedBeforeApprove.mergeBlock, {
          code: "review_required",
        });
        assert.ok(
          checkedBeforeApprove.databases[0].targets.every(
            (t) => t.conflictCount === 0,
          ),
        );

        await approve(pr.requestId, 1);
        const checkedAfterApprove = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pr.requestId,
        });
        assert.equal(checkedAfterApprove.mergeBlock, null);
        const merged = await invoke(b, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: 1,
        });
        assert.equal(merged.state, "merged");

        assert.equal(await schemaExists("s_a7"), false);
        assert.equal(await schemaExists("s_a7_new"), true);
        const cols = await columnsOf("s_a7_new", "orders");
        assert.deepEqual(
          cols.map((c) => c.name),
          ["id", "label", "tag", "note"],
        );
        assert.equal(cols[3].nullable, false);
        assert.deepEqual(await indexesOf("s_a7_new", "orders"), [
          "orders_label_note_idx",
        ]);
        const histNew = await invoke(b, "dataHistory.list", {
          rdb,
          schema: "s_a7_new",
        });
        assert.ok(histNew.items.some((i) => i.id === merged.applyId));
        const histDetail = await invoke(b, "dataHistory.get", {
          rdb,
          id: merged.applyId,
        });
        assert.equal(histDetail.changes.length, 7);
      }

      // 2. a8: schema.rename (PR v1) -> addColumn + alterColumn + indexCreate/Drop + dropColumn + table.rename (PR v2)
      {
        const issue = await createIssue(
          "a8 schema rename v1 -> table edits v2",
        );
        await devA.record(
          issue,
          (
            await invoke(a, "schema.rename", {
              rdb,
              branch: issue,
              schema: "s_a8",
              newName: "s_a8_new",
              local_changes: [],
              includeTargetId: true,
            })
          ).changes,
        );
        const pr = await devA.upload(issue, "create_pull_request", {
          title: "a8 v1",
          body: "rename s_a8",
          draft: false,
        });
        assert.equal(pr.dataVersion, 1);

        // Targeting old schema name s_a8 is rejected after schema.rename.
        for (const call of [
          () =>
            invoke(a, "table.alter", {
              rdb,
              branch: issue,
              schema: "s_a8",
              table: "orders",
              local_changes: [],
              addColumn: { name: "note", type: "text" },
            }),
          () =>
            invoke(a, "index.create", {
              rdb,
              branch: issue,
              schema: "s_a8",
              table: "orders",
              index: "bad_ix",
              columns: ["title"],
              local_changes: [],
            }),
          () =>
            invoke(a, "table.rename", {
              rdb,
              branch: issue,
              schema: "s_a8",
              table: "items",
              newName: "products",
              local_changes: [],
            }),
        ]) {
          await assert.rejects(call(), { code: "not_found", status: 404 });
        }

        // Targeting new schema name s_a8_new works across all supported structure edits.
        await devA.record(
          issue,
          (
            await invoke(a, "table.alter", {
              rdb,
              branch: issue,
              schema: "s_a8_new",
              table: "orders",
              local_changes: [],
              includeTargetId: true,
              addColumn: { name: "note", type: "text", defaultValue: "'a8'" },
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "index.create", {
              rdb,
              branch: issue,
              schema: "s_a8_new",
              table: "orders",
              index: "a8_tmp_idx",
              columns: ["note"],
              local_changes: await devA.local(issue),
              includeTargetId: true,
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "index.drop", {
              rdb,
              branch: issue,
              schema: "s_a8_new",
              table: "orders",
              index: "a8_tmp_idx",
              local_changes: await devA.local(issue),
              includeTargetId: true,
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "table.alter", {
              rdb,
              branch: issue,
              schema: "s_a8_new",
              table: "orders",
              dropColumn: "legacy",
              local_changes: await devA.local(issue),
              includeTargetId: true,
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "table.rename", {
              rdb,
              branch: issue,
              schema: "s_a8_new",
              table: "items",
              newName: "products",
              local_changes: await devA.local(issue),
              includeTargetId: true,
            })
          ).changes,
        );

        const v2 = await devA.upload(issue, "add_to_pull_request", {
          pullRequestId: pr.requestId,
          expectedDataVersion: 1,
        });
        assert.equal(v2.dataVersion, 2);

        // Reviewer B previews both tables on s_a8_new before merge.
        const bOrders = await invoke(b, "table.rows", {
          rdb,
          branch: issue,
          schema: "s_a8_new",
          table: "orders",
          local_changes: [],
        });
        assert.deepEqual(
          bOrders.rows.map((r) => r.values),
          [{ id: "1", title: "Alpha", note: "a8" }],
        );
        const bProducts = await invoke(b, "table.rows", {
          rdb,
          branch: issue,
          schema: "s_a8_new",
          table: "products",
          local_changes: [],
        });
        assert.deepEqual(
          bProducts.rows.map((r) => r.values),
          [{ id: "1", code: "X" }],
        );

        await approve(pr.requestId, 2);
        const checked = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pr.requestId,
        });
        assert.equal(checked.mergeBlock, null);
        const merged = await invoke(b, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: 2,
        });
        assert.equal(merged.state, "merged");

        assert.equal(await schemaExists("s_a8"), false);
        assert.equal(await schemaExists("s_a8_new"), true);
        assert.deepEqual(
          (await columnsOf("s_a8_new", "orders")).map((c) => c.name),
          ["id", "title", "note"],
        );
        assert.deepEqual(await indexesOf("s_a8_new", "orders"), []);
        assert.deepEqual(
          (await columnsOf("s_a8_new", "products")).map((c) => c.name),
          ["id", "code"],
        );
      }

      // 3. table.rename before & after schema.rename
      {
        const issue = await createIssue("table.rename around schema.rename");
        await devA.record(
          issue,
          (
            await invoke(a, "table.rename", {
              rdb,
              branch: issue,
              schema: "s_tr",
              table: "alpha",
              newName: "beta",
              local_changes: [],
              includeTargetId: true,
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "schema.rename", {
              rdb,
              branch: issue,
              schema: "s_tr",
              newName: "s_tr_v2",
              local_changes: await devA.local(issue),
              includeTargetId: true,
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "table.rename", {
              rdb,
              branch: issue,
              schema: "s_tr_v2",
              table: "beta",
              newName: "gamma",
              local_changes: await devA.local(issue),
              includeTargetId: true,
            })
          ).changes,
        );
        const pr = await devA.upload(issue, "create_pull_request", {
          title: "table rename around schema rename",
          body: "tr",
          draft: false,
        });
        await approve(pr.requestId, 1);
        const checked = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pr.requestId,
        });
        assert.equal(checked.mergeBlock, null);
        const merged = await invoke(b, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: 1,
        });
        assert.equal(merged.state, "merged");
        assert.equal(await schemaExists("s_tr"), false);
        assert.deepEqual(
          (await columnsOf("s_tr_v2", "gamma")).map((c) => c.name),
          ["id", "title"],
        );
      }

      // 4. Chained schema rename (s_chain -> s_chain_mid -> s_chain_final) with edits at each step
      {
        const issue = await createIssue("chained schema renames");
        await devA.record(
          issue,
          (
            await invoke(a, "table.alter", {
              rdb,
              branch: issue,
              schema: "s_chain",
              table: "orders",
              local_changes: [],
              includeTargetId: true,
              addColumn: { name: "c1", type: "text" },
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "schema.rename", {
              rdb,
              branch: issue,
              schema: "s_chain",
              newName: "s_chain_mid",
              local_changes: await devA.local(issue),
              includeTargetId: true,
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "table.alter", {
              rdb,
              branch: issue,
              schema: "s_chain_mid",
              table: "orders",
              local_changes: await devA.local(issue),
              includeTargetId: true,
              addColumn: { name: "c2", type: "text" },
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "schema.rename", {
              rdb,
              branch: issue,
              schema: "s_chain_mid",
              newName: "s_chain_final",
              local_changes: await devA.local(issue),
              includeTargetId: true,
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "table.alter", {
              rdb,
              branch: issue,
              schema: "s_chain_final",
              table: "orders",
              local_changes: await devA.local(issue),
              includeTargetId: true,
              column: "title",
              newName: "heading",
            })
          ).changes,
        );
        const pr = await devA.upload(issue, "create_pull_request", {
          title: "chained schema rename",
          body: "chain",
          draft: false,
        });
        await approve(pr.requestId, 1);
        const checked = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pr.requestId,
        });
        assert.equal(checked.mergeBlock, null);
        const merged = await invoke(b, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: 1,
        });
        assert.equal(merged.state, "merged");
        assert.equal(await schemaExists("s_chain"), false);
        assert.equal(await schemaExists("s_chain_mid"), false);
        assert.deepEqual(
          (await columnsOf("s_chain_final", "orders")).map((c) => c.name),
          ["id", "heading", "c1", "c2"],
        );
      }

      // 5. FK referencing another table in the SAME renamed schema
      {
        const issue = await createIssue("fk inside renamed schema");
        await devA.record(
          issue,
          (
            await invoke(a, "schema.rename", {
              rdb,
              branch: issue,
              schema: "s_fk",
              newName: "s_fk_v2",
              local_changes: [],
              includeTargetId: true,
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "table.alter", {
              rdb,
              branch: issue,
              schema: "s_fk_v2",
              table: "children",
              local_changes: await devA.local(issue),
              includeTargetId: true,
              addColumn: {
                name: "parent_id",
                type: "integer",
                defaultValue: "10",
                references: {
                  schema: "s_fk_v2",
                  table: "parents",
                  column: "id",
                  onDelete: "NO ACTION",
                },
              },
            })
          ).changes,
        );
        const pr = await devA.upload(issue, "create_pull_request", {
          title: "fk in renamed schema",
          body: "fk",
          draft: false,
        });
        await approve(pr.requestId, 1);
        const checked = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pr.requestId,
        });
        assert.equal(checked.mergeBlock, null);
        const merged = await invoke(b, "pullRequest.merge", {
          pullRequestId: pr.requestId,
          expectedDataVersion: 1,
        });
        assert.equal(merged.state, "merged");
        assert.deepEqual(
          (await columnsOf("s_fk_v2", "children")).map((c) => c.name),
          ["id", "name", "parent_id"],
        );
      }
    },
  );
});

test("P-283 a7·a8: Original direct apply (require_review: false), dependency expansion, idempotent retry, and zero partial apply on failure", async (t) => {
  await withStackFixture(
    t,
    async ({
      db,
      a,
      invoke,
      rdb,
      devA,
      uuid7,
      schemaExists,
      columnsOf,
      indexesOf,
    }) => {
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create schema o_a7`;
        await tx`create table o_a7.orders (id int primary key, title text, legacy text)`;
        await tx`insert into o_a7.orders values (1, 'A', 'L')`;

        await tx`create schema o_a8`;
        await tx`create table o_a8.orders (id int primary key, title text)`;
        await tx`insert into o_a8.orders values (1, 'B')`;
        await tx`create table o_a8.items (id int primary key, code text)`;

        await tx`create schema o_rb1`;
        await tx`create table o_rb1.orders (id int primary key, title text)`;
        await tx`create schema o_rb2`;
        await tx`create table o_rb2.orders (id int primary key, title text)`;
      });

      // 1. a7 order on Original + idempotent retry with same requestId
      {
        await devA.record(
          "original",
          (
            await invoke(a, "table.alter", {
              rdb,
              branch: "original",
              schema: "o_a7",
              table: "orders",
              local_changes: [],
              includeTargetId: true,
              addColumn: { name: "note", type: "text", defaultValue: "'orig'" },
            })
          ).changes,
        );
        await devA.record(
          "original",
          (
            await invoke(a, "schema.rename", {
              rdb,
              branch: "original",
              schema: "o_a7",
              newName: "o_a7_new",
              local_changes: await devA.local("original"),
              includeTargetId: true,
            })
          ).changes,
        );
        await devA.record(
          "original",
          (
            await invoke(a, "index.create", {
              rdb,
              branch: "original",
              schema: "o_a7_new",
              table: "orders",
              index: "o_a7_note_idx",
              columns: ["note"],
              local_changes: await devA.local("original"),
              includeTargetId: true,
            })
          ).changes,
        );
        await devA.record(
          "original",
          (
            await invoke(a, "table.alter", {
              rdb,
              branch: "original",
              schema: "o_a7_new",
              table: "orders",
              dropColumn: "legacy",
              local_changes: await devA.local("original"),
              includeTargetId: true,
            })
          ).changes,
        );
        const snapshotBefore = await devA.local("original");
        const reqId = await uuid7();
        const res1 = await devA.applyOriginal(reqId);
        assert.equal(res1.state, "applied");
        assert.equal(res1.accepted.length, 4);
        assert.equal((await devA.local("original")).length, 0);

        // Idempotent retry of data.apply with same requestId & payload returns identical receipt.
        const retry = await invoke(a, "data.apply", {
          rdb,
          requestId: reqId,
          dataChanges: snapshotBefore,
        });
        assert.equal(retry.state, "applied");
        assert.equal(retry.history.id, res1.history.id);

        assert.equal(await schemaExists("o_a7"), false);
        assert.equal(await schemaExists("o_a7_new"), true);
        assert.deepEqual(
          (await columnsOf("o_a7_new", "orders")).map((c) => c.name),
          ["id", "title", "note"],
        );
        assert.deepEqual(await indexesOf("o_a7_new", "orders"), [
          "o_a7_note_idx",
        ]);
      }

      // 2. a8 order on Original + partial selection auto-expands prerequisite schema.rename
      {
        await devA.record(
          "original",
          (
            await invoke(a, "schema.rename", {
              rdb,
              branch: "original",
              schema: "o_a8",
              newName: "o_a8_new",
              local_changes: [],
              includeTargetId: true,
            })
          ).changes,
        );
        await devA.record(
          "original",
          (
            await invoke(a, "table.alter", {
              rdb,
              branch: "original",
              schema: "o_a8_new",
              table: "orders",
              local_changes: await devA.local("original"),
              includeTargetId: true,
              addColumn: { name: "tag", type: "text", defaultValue: "'v'" },
            })
          ).changes,
        );
        await devA.record(
          "original",
          (
            await invoke(a, "table.rename", {
              rdb,
              branch: "original",
              schema: "o_a8_new",
              table: "items",
              newName: "catalog_items",
              local_changes: await devA.local("original"),
              includeTargetId: true,
            })
          ).changes,
        );
        const local = await devA.local("original");
        const ordersTargetId = local.find(
          (c) => c.targetKind === "table" && c.tableName === "orders",
        ).targetId;
        // Select ONLY orders target; device selection must auto-include prerequisite schema.rename!
        const partial = await devA.applyOriginal(await uuid7(), [
          ordersTargetId,
        ]);
        assert.equal(partial.state, "applied");
        assert.equal(partial.accepted.length, 2);
        assert.equal(await schemaExists("o_a8"), false);
        assert.equal(await schemaExists("o_a8_new"), true);
        assert.deepEqual(
          (await columnsOf("o_a8_new", "orders")).map((c) => c.name),
          ["id", "title", "tag"],
        );
        // Apply remaining table.rename on o_a8_new.items (now live in PG!)
        const rest = await devA.applyOriginal(await uuid7());
        assert.equal(rest.state, "applied");
        assert.deepEqual(
          (await columnsOf("o_a8_new", "catalog_items")).map((c) => c.name),
          ["id", "code"],
        );
      }

      // 3. Rollback (zero partial apply): schema.rename succeeds then table.alter fails -> schema stays original
      {
        const histBefore = (await invoke(a, "dataHistory.list", { rdb })).items
          .length;
        await devA.record(
          "original",
          (
            await invoke(a, "schema.rename", {
              rdb,
              branch: "original",
              schema: "o_rb1",
              newName: "o_rb1_new",
              local_changes: [],
              includeTargetId: true,
            })
          ).changes,
        );
        await devA.record(
          "original",
          (
            await invoke(a, "table.alter", {
              rdb,
              branch: "original",
              schema: "o_rb1_new",
              table: "orders",
              local_changes: await devA.local("original"),
              includeTargetId: true,
              addColumn: { name: "note", type: "text" },
            })
          ).changes,
        );
        // Externally alter o_rb1.orders before apply
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`alter table o_rb1.orders add column ext text`;
        });
        const res = await devA.applyOriginal(await uuid7());
        assert.equal(res.state, "conflicts");
        assert.equal(await schemaExists("o_rb1"), true);
        assert.equal(await schemaExists("o_rb1_new"), false);
        assert.deepEqual(
          (await columnsOf("o_rb1", "orders")).map((c) => c.name),
          ["id", "title", "ext"],
        );
        assert.equal(
          (await invoke(a, "dataHistory.list", { rdb })).items.length,
          histBefore,
        );
        // Test o_rb2: addColumn succeeds then schema.rename collides -> addColumn rolled back
        const rb2Add = (
          await invoke(a, "table.alter", {
            rdb,
            branch: "original",
            schema: "o_rb2",
            table: "orders",
            local_changes: [],
            addColumn: { name: "note", type: "text" },
          })
        ).changes[0];
        const recAdd = {
          ...rb2Add,
          id: postId(),
          targetId: await uuid7(),
          seq: 1,
          version: 1,
          recordedBy: a.id,
          recordedAgent: null,
          recordedAt: new Date().toISOString(),
        };
        delete recAdd.branch;
        const rb2Ren = (
          await invoke(a, "schema.rename", {
            rdb,
            branch: "original",
            schema: "o_rb2",
            newName: "o_rb2_new",
            local_changes: [recAdd],
          })
        ).changes[0];
        const recRen = {
          ...rb2Ren,
          id: postId(),
          targetId: await uuid7(),
          seq: 2,
          version: 1,
          recordedBy: a.id,
          recordedAgent: null,
          recordedAt: new Date().toISOString(),
        };
        delete recRen.branch;
        // Externally create colliding destination schema o_rb2_new
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`create schema o_rb2_new`;
        });
        const rb2Res = await invoke(a, "data.apply", {
          rdb,
          requestId: await uuid7(),
          dataChanges: [recAdd, recRen],
        });
        assert.equal(rb2Res.state, "conflicts");
        assert.equal(await schemaExists("o_rb2"), true);
        assert.deepEqual(
          (await columnsOf("o_rb2", "orders")).map((c) => c.name),
          ["id", "title"],
        );
        assert.equal(
          (await invoke(a, "dataHistory.list", { rdb })).items.length,
          histBefore,
        );
      }
    },
  );
});

test("P-283 a7·a8: OID/hash verification, collision rejection, schema.drop isolation, and c4 row-edit block preserved", async (t) => {
  await withStackFixture(
    t,
    async ({
      db,
      a,
      b,
      invoke,
      rdb,
      devA,
      uuid7,
      createIssue,
      approve,
      schemaExists,
      columnsOf,
    }) => {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create schema g_oid`;
        await tx`create table g_oid.orders (id int primary key, title text)`;
        await tx`insert into g_oid.orders values (1, 'A')`;

        await tx`create schema g_ix`;
        await tx`create table g_ix.t1 (id int primary key, title text)`;
        await tx`create table g_ix.t2 (id int primary key, title text)`;

        await tx`create schema g_drop`;
        await tx`create table g_drop.orders (id int primary key, title text)`;

        await tx`create schema g_c4`;
        await tx`create table g_c4.orders (id int primary key, title text)`;
        await tx`insert into g_c4.orders values (1, 'Alpha')`;

        await tx`create schema g_row_first`;
        await tx`create table g_row_first.orders (id int primary key, title text)`;
        await tx`insert into g_row_first.orders values (1, 'Alpha')`;
      });

      // 1. Same-name schema replacement (OID changed) rejected at checkData & forced merge with 0 partial apply
      {
        const issue = await createIssue("schema OID replacement");
        await devA.record(
          issue,
          (
            await invoke(a, "schema.rename", {
              rdb,
              branch: issue,
              schema: "g_oid",
              newName: "g_oid_v2",
              local_changes: [],
              includeTargetId: true,
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "table.alter", {
              rdb,
              branch: issue,
              schema: "g_oid_v2",
              table: "orders",
              local_changes: await devA.local(issue),
              includeTargetId: true,
              addColumn: { name: "note", type: "text" },
            })
          ).changes,
        );
        const pr = await devA.upload(issue, "create_pull_request", {
          title: "oid test",
          body: "oid",
          draft: false,
        });
        // Drop and recreate g_oid with same name & table (new schema OID and new table OID)
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`drop schema g_oid cascade`;
          await tx`create schema g_oid`;
          await tx`create table g_oid.orders (id int primary key, title text)`;
          await tx`insert into g_oid.orders values (1, 'A')`;
        });
        const checked = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pr.requestId,
        });
        assert.equal(checked.mergeBlock?.code, "conflicts");
        assert.ok(
          checked.databases[0].targets.some((t) => t.conflictCount > 0),
        );
        await approve(pr.requestId, 1);
        await assert.rejects(
          invoke(b, "pullRequest.merge", {
            pullRequestId: pr.requestId,
            expectedDataVersion: 1,
          }),
          { code: "not_mergeable", status: 409 },
        );
        assert.equal(await schemaExists("g_oid"), true);
        assert.equal(await schemaExists("g_oid_v2"), false);
        assert.deepEqual(
          (await columnsOf("g_oid", "orders")).map((c) => c.name),
          ["id", "title"],
        );
      }

      // 2. Cross-table index name collision across schema.rename
      {
        const issue = await createIssue("cross-table index collision");
        await devA.record(
          issue,
          (
            await invoke(a, "index.create", {
              rdb,
              branch: issue,
              schema: "g_ix",
              table: "t1",
              index: "shared_idx",
              columns: ["title"],
              local_changes: [],
              includeTargetId: true,
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "schema.rename", {
              rdb,
              branch: issue,
              schema: "g_ix",
              newName: "g_ix_v2",
              local_changes: await devA.local(issue),
              includeTargetId: true,
            })
          ).changes,
        );
        await assert.rejects(
          invoke(a, "index.create", {
            rdb,
            branch: issue,
            schema: "g_ix_v2",
            table: "t2",
            index: "shared_idx",
            columns: ["title"],
            local_changes: await devA.local(issue),
            includeTargetId: true,
          }),
          { code: "invalid_input" },
        );
      }

      // 3. Preserved schema.drop isolation (old name 404, non-empty branch changes 409, schema.drop blocks later edits 409)
      {
        const issue = await createIssue("schema.drop isolation");
        await devA.record(
          issue,
          (
            await invoke(a, "schema.rename", {
              rdb,
              branch: issue,
              schema: "g_drop",
              newName: "g_drop_v2",
              local_changes: [],
              includeTargetId: true,
            })
          ).changes,
        );
        await assert.rejects(
          invoke(a, "schema.drop", {
            rdb,
            branch: issue,
            schema: "g_drop",
            local_changes: await devA.local(issue),
          }),
          { code: "not_found", status: 404 },
        );
        await devA.record(
          issue,
          (
            await invoke(a, "table.alter", {
              rdb,
              branch: issue,
              schema: "g_drop_v2",
              table: "orders",
              local_changes: await devA.local(issue),
              includeTargetId: true,
              addColumn: { name: "note", type: "text" },
            })
          ).changes,
        );
        await assert.rejects(
          invoke(a, "schema.drop", {
            rdb,
            branch: issue,
            schema: "g_drop_v2",
            local_changes: await devA.local(issue),
          }),
          { code: "conflict", status: 409 },
        );

        const issue2 = await createIssue("schema.drop blocks later addColumn");
        await devA.record(
          issue2,
          (
            await invoke(a, "schema.drop", {
              rdb,
              branch: issue2,
              schema: "g_drop",
              local_changes: [],
            })
          ).changes,
        );
        await assert.rejects(
          invoke(a, "table.alter", {
            rdb,
            branch: issue2,
            schema: "g_drop",
            table: "orders",
            local_changes: await devA.local(issue2),
            addColumn: { name: "note", type: "text" },
          }),
          { code: "conflict", status: 409 },
        );
      }

      // 4. Preserved c4: row editing blocked while schema.rename is pending + unsupported structure ops blocked
      {
        const issue = await createIssue("c4 row editing blocked with stack");
        await devA.record(
          issue,
          (
            await invoke(a, "schema.rename", {
              rdb,
              branch: issue,
              schema: "g_c4",
              newName: "g_c4_v2",
              local_changes: [],
              includeTargetId: true,
            })
          ).changes,
        );
        await devA.record(
          issue,
          (
            await invoke(a, "table.alter", {
              rdb,
              branch: issue,
              schema: "g_c4_v2",
              table: "orders",
              local_changes: await devA.local(issue),
              includeTargetId: true,
              addColumn: { name: "note", type: "text" },
            })
          ).changes,
        );
        const local = await devA.local(issue);
        const preview = await invoke(a, "table.rows", {
          rdb,
          branch: issue,
          schema: "g_c4_v2",
          table: "orders",
          local_changes: local,
          includeEditSource: true,
        });
        assert.equal(preview.branch_row_editing, "schema_rename_pending");
        assert.equal(preview.relationOid, undefined);
        assert.equal(preview.rows[0].editStamp, undefined);

        for (const schema of ["g_c4", "g_c4_v2"]) {
          await assert.rejects(
            invoke(a, "row.insert", {
              rdb,
              branch: issue,
              schema,
              table: "orders",
              local_changes: local,
              values: { id: "2", title: "Beta" },
            }),
            {
              code: "conflict",
              status: 409,
              message: "This branch renames or deletes the schema.",
            },
          );
          await assert.rejects(
            invoke(a, "data.execute", {
              rdb,
              branch: issue,
              query_id: await uuid7(),
              sql: `update ${schema}.orders set title = 'Beta' where id = 1`,
              local_changes: local,
            }),
            {
              code: "conflict",
              status: 409,
              message: "This branch renames or deletes the schema.",
            },
          );
        }
        // Stacked table comment after schema.rename + addColumn succeeds (P-283 stacked comments).
        const stackedComment = await invoke(a, "comment.set", {
          rdb,
          branch: issue,
          schema: "g_c4_v2",
          table: "orders",
          description: "desc",
          local_changes: local,
        });
        assert.equal(stackedComment.changes.length, 1);
        assert.equal(stackedComment.changes[0].after.description, "desc");
        // Same-table conflicting structure operations stay blocked at 409.
        await assert.rejects(
          invoke(a, "table.drop", {
            rdb,
            branch: issue,
            schema: "g_c4_v2",
            table: "orders",
            local_changes: local,
          }),
          { code: "conflict", status: 409 },
        );
        // Old schema name remains 404 for table.create.
        await assert.rejects(
          invoke(a, "table.create", {
            rdb,
            branch: issue,
            schema: "g_c4",
            table: "brand_new",
            columns: [{ name: "id", type: "bigint", primaryKey: true }],
            local_changes: local,
          }),
          { code: "not_found", status: 404 },
        );

        // Existing row change blocks schema.rename.
        const issueRow = await createIssue("row change blocks schema.rename");
        await devA.record(
          issueRow,
          (
            await invoke(a, "row.insert", {
              rdb,
              branch: issueRow,
              schema: "g_row_first",
              table: "orders",
              local_changes: [],
              values: { id: "2", title: "Beta" },
            })
          ).changes,
        );
        await assert.rejects(
          invoke(a, "schema.rename", {
            rdb,
            branch: issueRow,
            schema: "g_row_first",
            newName: "g_row_first_v2",
            local_changes: await devA.local(issueRow),
          }),
          { code: "conflict", status: 409 },
        );
      }
    },
  );
});
