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
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

async function withTwoDevices(t, run) {
  const dirA = await mkdtemp(join(tmpdir(), "stack-ren-add-a-"));
  const dirB = await mkdtemp(join(tmpdir(), "stack-ren-add-b-"));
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

      const wrapChange = ({ branch: _b, ...c }, targetId, seq = 1) => ({
        ...c,
        id: postId(),
        version: 1,
        seq,
        targetId,
        recordedBy: a.id,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
      });

      await run({
        ...fixture,
        devA: makeDevice(a, deviceA),
        devB: makeDevice(b, deviceB),
        origA: makeDevice(a, deviceA, "original"),
        track,
        wrapChange,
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

test("P-283 a5 & a6: single-member addColumn -> table.rename and table.rename -> addColumn (new name) record, preview, diff, checkData, approve, merge, and log History", async (t) => {
  await withTwoDevices(t, async (ctx) => {
    const { a, b, db, invoke, rdb, branch, devA, track, approve } = ctx;
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.p283_parents (id int primary key)`;
      await tx`insert into public.p283_parents values (10), (20)`;
      await tx`create table public.t_a5 (id int primary key, title text not null)`;
      await tx`insert into public.t_a5 values (1, 'Alpha'), (2, 'Beta')`;
      await tx`create table public.t_a6 (id int primary key, title text not null)`;
      await tx`insert into public.t_a6 values (1, 'One'), (2, 'Two')`;
    });
    const a5Oid = await track("public", "t_a5");
    const a6Oid = await track("public", "t_a6");

    // ---- a5: addColumn (constrained) -> table.rename -> row edits on new name ----
    await devA.record(
      (
        await invoke(a, "table.alter", {
          rdb,
          branch,
          schema: "public",
          table: "t_a5",
          includeTargetId: true,
          local_changes: await devA.local(),
          addColumn: {
            name: "status",
            type: "text",
            nullable: false,
            defaultValue: "'new'",
          },
        })
      ).changes,
    );
    await devA.record(
      (
        await invoke(a, "table.alter", {
          rdb,
          branch,
          schema: "public",
          table: "t_a5",
          includeTargetId: true,
          local_changes: await devA.local(),
          addColumn: {
            name: "parent_id",
            type: "integer",
            nullable: true,
            references: {
              schema: "public",
              table: "p283_parents",
              column: "id",
              onDelete: "RESTRICT",
            },
          },
        })
      ).changes,
    );
    const a5Rename = await invoke(a, "table.rename", {
      rdb,
      branch,
      schema: "public",
      table: "t_a5",
      newName: "t_a5_new",
      includeTargetId: true,
      local_changes: await devA.local(),
    });
    const a5FirstTargetId = (await devA.local()).find(
      (c) => c.tableName === "t_a5",
    ).targetId;
    assert.equal(a5Rename.changes[0].targetId, a5FirstTargetId);
    await devA.record(a5Rename.changes);

    // Old name is gone on branch; new name shows both added columns + defaults.
    await assert.rejects(
      invoke(a, "table.rows", {
        rdb,
        branch,
        schema: "public",
        table: "t_a5",
        local_changes: await devA.local(),
      }),
      { status: 404 },
    );
    const a5Page = await invoke(a, "table.rows", {
      rdb,
      branch,
      schema: "public",
      table: "t_a5_new",
      sort: { column: "id", direction: "asc" },
      local_changes: await devA.local(),
      includeEditSource: true,
    });
    assert.deepEqual(
      a5Page.rows.map((r) => r.values),
      [
        { id: "1", title: "Alpha", status: "new", parent_id: null },
        { id: "2", title: "Beta", status: "new", parent_id: null },
      ],
    );
    const a5Edit = await invoke(a, "row.beginEdit", {
      rdb,
      branch,
      schema: "public",
      table: "t_a5_new",
      relationOid: a5Oid,
      row_key: a5Page.rows[0].rowKey,
      editStamp: a5Page.rows[0].editStamp,
      local_changes: await devA.local(),
    });
    await devA.record(
      (
        await invoke(a, "row.update", {
          rdb,
          branch,
          schema: "public",
          table: "t_a5_new",
          relationOid: a5Oid,
          row_key: a5Page.rows[0].rowKey,
          originalRowId: a5Edit.originalRowId,
          before: a5Edit.before,
          values: { status: "active", parent_id: "10" },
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
          sql: "update public.t_a5_new set status='done', parent_id=20 where id=2",
          local_changes: await devA.local(),
        })
      ).changes,
    );

    // ---- a6: table.rename -> addColumn on NEW name (old name rejected) -> row edits ----
    await devA.record(
      (
        await invoke(a, "table.rename", {
          rdb,
          branch,
          schema: "public",
          table: "t_a6",
          newName: "t_a6_new",
          includeTargetId: true,
          local_changes: await devA.local(),
        })
      ).changes,
    );
    const a6TargetId = (await devA.local()).find(
      (c) => c.tableName === "t_a6",
    ).targetId;
    // Adding on the renamed-away old name MUST be rejected!
    await assert.rejects(
      invoke(a, "table.alter", {
        rdb,
        branch,
        schema: "public",
        table: "t_a6",
        includeTargetId: true,
        local_changes: await devA.local(),
        addColumn: { name: "bad_old", type: "text" },
      }),
      { status: 404 },
    );
    const a6Add1 = await invoke(a, "table.alter", {
      rdb,
      branch,
      schema: "public",
      table: "t_a6_new",
      includeTargetId: true,
      local_changes: await devA.local(),
      addColumn: {
        name: "code",
        type: "text",
        nullable: true,
        unique: true,
      },
    });
    assert.equal(a6Add1.changes[0].targetId, a6TargetId);
    assert.equal(a6Add1.changes[0].tableName, "t_a6_new");
    assert.equal(a6Add1.changes[0].before.relationOid, a6Oid);
    await devA.record(a6Add1.changes);

    const a6Add2 = await invoke(a, "table.alter", {
      rdb,
      branch,
      schema: "public",
      table: "t_a6_new",
      includeTargetId: true,
      local_changes: await devA.local(),
      addColumn: {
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
    });
    assert.equal(a6Add2.changes[0].targetId, a6TargetId);
    await devA.record(a6Add2.changes);

    // Duplicate column name on renamed table is rejected.
    await assert.rejects(
      invoke(a, "table.alter", {
        rdb,
        branch,
        schema: "public",
        table: "t_a6_new",
        includeTargetId: true,
        local_changes: await devA.local(),
        addColumn: { name: "code", type: "text" },
      }),
      { code: "invalid_input" },
    );

    const a6Page = await invoke(a, "table.rows", {
      rdb,
      branch,
      schema: "public",
      table: "t_a6_new",
      sort: { column: "id", direction: "asc" },
      local_changes: await devA.local(),
      includeEditSource: true,
    });
    const a6Edit = await invoke(a, "row.beginEdit", {
      rdb,
      branch,
      schema: "public",
      table: "t_a6_new",
      relationOid: a6Oid,
      row_key: a6Page.rows[0].rowKey,
      editStamp: a6Page.rows[0].editStamp,
      local_changes: await devA.local(),
    });
    await devA.record(
      (
        await invoke(a, "row.update", {
          rdb,
          branch,
          schema: "public",
          table: "t_a6_new",
          relationOid: a6Oid,
          row_key: a6Page.rows[0].rowKey,
          originalRowId: a6Edit.originalRowId,
          before: a6Edit.before,
          values: { code: "C-1", owner_id: a.id },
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
          table: "t_a6_new",
          values: { id: "3", title: "Three", code: "C-3", owner_id: b.id },
          local_changes: await devA.local(),
        })
      ).changes,
    );

    // Upload both a5 and a6 in one Data PR, check Diff & checkData, approve, merge.
    const histBefore = await ctx.historyCount();
    const pr = await devA.upload("create_pull_request", {
      body: "P-283 a5 & a6 combined",
      draft: false,
    });
    for (const table of ["t_a5_new", "t_a6_new"]) {
      const diff = await invoke(b, "dataDiff.get", {
        pullRequestId: pr.requestId,
        rdb,
        schema: "public",
        table,
        includeConflicts: true,
        includeRenames: true,
        includeColumnAdds: true,
      });
      assert.deepEqual(diff.conflicts, []);
      assert.ok(
        diff.changes.some((c) => c.op === "structure" && "column" in c.after),
        `expected addColumn in Diff for ${table}`,
      );
      assert.ok(
        diff.changes.some((c) => c.op === "structure" && "name" in c.after),
        `expected table.rename in Diff for ${table}`,
      );
    }
    const checked = await invoke(b, "pullRequest.checkData", {
      pullRequestId: pr.requestId,
    });
    assert.deepEqual(checked.mergeBlock, { code: "review_required" });
    const visible = checked.databases.find((d) => d.access === "visible");
    assert.equal(visible.targets.length, 2);
    for (const target of visible.targets) assert.equal(target.conflictCount, 0);

    await approve(pr.requestId, pr.dataVersion, b);
    const merged = await invoke(b, "pullRequest.merge", {
      pullRequestId: pr.requestId,
      expectedDataVersion: pr.dataVersion,
    });
    assert.equal(merged.state, "merged");
    assert.equal(await ctx.historyCount(), histBefore + 1);

    assert.deepEqual(
      (
        await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "t_a5_new",
          sort: { column: "id", direction: "asc" },
        })
      ).rows.map((r) => r.values),
      [
        { id: "1", title: "Alpha", status: "active", parent_id: "10" },
        { id: "2", title: "Beta", status: "done", parent_id: "20" },
      ],
    );
    assert.deepEqual(
      (
        await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "t_a6_new",
          sort: { column: "id", direction: "asc" },
        })
      ).rows.map((r) => r.values),
      [
        { id: "1", title: "One", code: "C-1", owner_id: a.id },
        { id: "2", title: "Two", code: null, owner_id: null },
        { id: "3", title: "Three", code: "C-3", owner_id: b.id },
      ],
    );
  });
});

test("P-283 a5/a6 two-member PR v1->v2: Member A renames in v1, Member B adds column on new name in v2 (and reverse order) + chained renames + OID chain isolation", async (t) => {
  await withTwoDevices(t, async (ctx) => {
    const { a, b, db, invoke, rdb, branch, devA, devB, track, approve } = ctx;
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.v12_a6 (id int primary key, title text not null)`;
      await tx`insert into public.v12_a6 values (1, 'Init')`;
      await tx`create table public.v12_a5 (id int primary key, title text not null)`;
      await tx`insert into public.v12_a5 values (1, 'Base')`;
      await tx`create table public.chain_beta (id int primary key, btext text not null)`;
      await tx`insert into public.chain_beta values (1, 'B')`;
      await tx`create table public.chain_alpha (id int primary key, atext text not null)`;
      await tx`insert into public.chain_alpha values (1, 'A')`;
    });
    const a6Oid = await track("public", "v12_a6");
    await track("public", "v12_a5");
    await track("public", "chain_beta");
    await track("public", "chain_alpha");

    // PR v1 by Member A: rename v12_a6 -> v12_a6_v2, addColumn on v12_a5, and rename chain beta->gamma, alpha->beta
    await devA.record(
      (
        await invoke(a, "table.rename", {
          rdb,
          branch,
          schema: "public",
          table: "v12_a6",
          newName: "v12_a6_v2",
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
          table: "v12_a5",
          includeTargetId: true,
          local_changes: await devA.local(),
          addColumn: {
            name: "tier",
            type: "text",
            nullable: false,
            defaultValue: "'std'",
          },
        })
      ).changes,
    );
    await devA.record(
      (
        await invoke(a, "table.rename", {
          rdb,
          branch,
          schema: "public",
          table: "chain_beta",
          newName: "chain_gamma",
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
          table: "chain_alpha",
          newName: "chain_beta",
          includeTargetId: true,
          local_changes: await devA.local(),
        })
      ).changes,
    );
    const prV1 = await devA.upload("create_pull_request", {
      body: "v1",
      draft: false,
    });
    assert.equal(prV1.dataVersion, 1);

    // PR v2 by Member B:
    // 1. Add column on v12_a6_v2 (a6 on top of PR v1), then rename again v12_a6_v2 -> v12_a6_v3, then add another column!
    await devB.record(
      (
        await invoke(b, "table.alter", {
          rdb,
          branch,
          schema: "public",
          table: "v12_a6_v2",
          includeTargetId: true,
          local_changes: await devB.local(),
          addColumn: {
            name: "flag",
            type: "text",
            nullable: false,
            defaultValue: "'on'",
          },
        })
      ).changes,
    );
    await devB.record(
      (
        await invoke(b, "table.rename", {
          rdb,
          branch,
          schema: "public",
          table: "v12_a6_v2",
          newName: "v12_a6_v3",
          includeTargetId: true,
          local_changes: await devB.local(),
        })
      ).changes,
    );
    await devB.record(
      (
        await invoke(b, "table.alter", {
          rdb,
          branch,
          schema: "public",
          table: "v12_a6_v3",
          includeTargetId: true,
          local_changes: await devB.local(),
          addColumn: {
            name: "tag",
            type: "text",
            nullable: false,
            defaultValue: "'v3'",
          },
        })
      ).changes,
    );
    // Row edit on v12_a6_v3 after chained rename + 2 added columns
    const pageV3 = await invoke(b, "table.rows", {
      rdb,
      branch,
      schema: "public",
      table: "v12_a6_v3",
      local_changes: await devB.local(),
      includeEditSource: true,
    });
    const editV3 = await invoke(b, "row.beginEdit", {
      rdb,
      branch,
      schema: "public",
      table: "v12_a6_v3",
      relationOid: a6Oid,
      row_key: pageV3.rows[0].rowKey,
      editStamp: pageV3.rows[0].editStamp,
      local_changes: await devB.local(),
    });
    await devB.record(
      (
        await invoke(b, "row.update", {
          rdb,
          branch,
          schema: "public",
          table: "v12_a6_v3",
          relationOid: a6Oid,
          row_key: pageV3.rows[0].rowKey,
          originalRowId: editV3.originalRowId,
          before: editV3.before,
          values: { flag: "custom", tag: "final" },
          local_changes: await devB.local(),
        })
      ).changes,
    );
    // 2. Rename v12_a5 -> v12_a5_v2 (a5 on top of PR v1's addColumn)
    await devB.record(
      (
        await invoke(b, "table.rename", {
          rdb,
          branch,
          schema: "public",
          table: "v12_a5",
          newName: "v12_a5_v2",
          includeTargetId: true,
          local_changes: await devB.local(),
        })
      ).changes,
    );
    // 3. Add column on chain_beta (which is actually chain_alpha's OID!)
    await devB.record(
      (
        await invoke(b, "table.alter", {
          rdb,
          branch,
          schema: "public",
          table: "chain_beta",
          includeTargetId: true,
          local_changes: await devB.local(),
          addColumn: {
            name: "alpha_only",
            type: "text",
            nullable: false,
            defaultValue: "'yes'",
          },
        })
      ).changes,
    );

    const prV2 = await devB.upload("add_to_pull_request", {
      pullRequestId: prV1.requestId,
      expectedDataVersion: prV1.dataVersion,
    });
    assert.equal(prV2.dataVersion, 2);

    const checked = await invoke(a, "pullRequest.checkData", {
      pullRequestId: prV1.requestId,
    });
    assert.deepEqual(checked.mergeBlock, { code: "review_required" });
    for (const target of checked.databases.find((d) => d.access === "visible")
      .targets)
      assert.equal(target.conflictCount, 0);

    // Approve & merge as Member B (PR author is A, so B approves)
    await approve(prV1.requestId, prV2.dataVersion, b);
    const merged = await invoke(b, "pullRequest.merge", {
      pullRequestId: prV1.requestId,
      expectedDataVersion: prV2.dataVersion,
    });
    assert.equal(merged.state, "merged");

    assert.deepEqual(
      (
        await invoke(a, "table.rows", {
          rdb,
          schema: "public",
          table: "v12_a6_v3",
        })
      ).rows.map((r) => r.values),
      [{ id: "1", title: "Init", flag: "custom", tag: "final" }],
    );
    assert.deepEqual(
      (
        await invoke(a, "table.rows", {
          rdb,
          schema: "public",
          table: "v12_a5_v2",
        })
      ).rows.map((r) => r.values),
      [{ id: "1", title: "Base", tier: "std" }],
    );
    // OID chain isolation: chain_beta (= old chain_alpha) got alpha_only; chain_gamma (= old chain_beta) did NOT!
    assert.deepEqual(
      (
        await invoke(a, "table.rows", {
          rdb,
          schema: "public",
          table: "chain_beta",
        })
      ).rows.map((r) => r.values),
      [{ id: "1", atext: "A", alpha_only: "yes" }],
    );
    assert.deepEqual(
      (
        await invoke(a, "table.rows", {
          rdb,
          schema: "public",
          table: "chain_gamma",
        })
      ).rows.map((r) => r.values),
      [{ id: "1", btext: "B" }],
    );
  });
});

test("P-283 a5 & a6 Original Apply: clean apply, idempotent retry, and full atomic rollback (0 partial apply) on failure", async (t) => {
  await withTwoDevices(t, async (ctx) => {
    const { a, b, db, invoke, rdb, origA, track } = ctx;
    await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.orig_parents (id int primary key)`;
      await tx`insert into public.orig_parents values (10)`;
      await tx`create table public.orig_a5 (id int primary key, title text not null)`;
      await tx`insert into public.orig_a5 values (1, 'A5')`;
      await tx`create table public.orig_a6 (id int primary key, title text not null)`;
      await tx`insert into public.orig_a6 values (1, 'A6')`;
      await tx`create table public.orig_fail_a5 (id int primary key, title text not null)`;
      await tx`insert into public.orig_fail_a5 values (1, 'F5')`;
      await tx`create table public.orig_fail_a6 (id int primary key, title text not null)`;
      await tx`insert into public.orig_fail_a6 values (1, 'F6')`;
    });
    const a5Oid = await track("public", "orig_a5");
    const a6Oid = await track("public", "orig_a6");
    await track("public", "orig_fail_a5");
    await track("public", "orig_fail_a6");

    // 1. Clean Original Apply for both a5 and a6 + idempotent retry
    await origA.record(
      (
        await invoke(a, "table.alter", {
          rdb,
          branch: "original",
          schema: "public",
          table: "orig_a5",
          includeTargetId: true,
          local_changes: await origA.local(),
          addColumn: {
            name: "note",
            type: "text",
            nullable: false,
            defaultValue: "'ok'",
          },
        })
      ).changes,
    );
    await origA.record(
      (
        await invoke(a, "table.rename", {
          rdb,
          branch: "original",
          schema: "public",
          table: "orig_a5",
          newName: "orig_a5_v2",
          includeTargetId: true,
          local_changes: await origA.local(),
        })
      ).changes,
    );
    const p5 = await invoke(a, "table.rows", {
      rdb,
      branch: "original",
      schema: "public",
      table: "orig_a5_v2",
      local_changes: await origA.local(),
      includeEditSource: true,
    });
    const b5 = await invoke(a, "row.beginEdit", {
      rdb,
      branch: "original",
      schema: "public",
      table: "orig_a5_v2",
      relationOid: a5Oid,
      row_key: p5.rows[0].rowKey,
      editStamp: p5.rows[0].editStamp,
      local_changes: await origA.local(),
    });
    await origA.record(
      (
        await invoke(a, "row.update", {
          rdb,
          branch: "original",
          schema: "public",
          table: "orig_a5_v2",
          relationOid: a5Oid,
          row_key: p5.rows[0].rowKey,
          originalRowId: b5.originalRowId,
          before: b5.before,
          values: { note: "applied-a5" },
          local_changes: await origA.local(),
        })
      ).changes,
    );

    await origA.record(
      (
        await invoke(a, "table.rename", {
          rdb,
          branch: "original",
          schema: "public",
          table: "orig_a6",
          newName: "orig_a6_v2",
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
          table: "orig_a6_v2",
          includeTargetId: true,
          local_changes: await origA.local(),
          addColumn: {
            name: "parent_id",
            type: "integer",
            nullable: true,
            references: {
              schema: "public",
              table: "orig_parents",
              column: "id",
              onDelete: "RESTRICT",
            },
          },
        })
      ).changes,
    );
    const p6 = await invoke(a, "table.rows", {
      rdb,
      branch: "original",
      schema: "public",
      table: "orig_a6_v2",
      local_changes: await origA.local(),
      includeEditSource: true,
    });
    const b6 = await invoke(a, "row.beginEdit", {
      rdb,
      branch: "original",
      schema: "public",
      table: "orig_a6_v2",
      relationOid: a6Oid,
      row_key: p6.rows[0].rowKey,
      editStamp: p6.rows[0].editStamp,
      local_changes: await origA.local(),
    });
    await origA.record(
      (
        await invoke(a, "row.update", {
          rdb,
          branch: "original",
          schema: "public",
          table: "orig_a6_v2",
          relationOid: a6Oid,
          row_key: p6.rows[0].rowKey,
          originalRowId: b6.originalRowId,
          before: b6.before,
          values: { parent_id: "10" },
          local_changes: await origA.local(),
        })
      ).changes,
    );

    const changes = await origA.local();
    const requestId = postId();
    const histBefore = await ctx.historyCount();
    const first = await invoke(a, "data.apply", {
      rdb,
      requestId,
      dataChanges: changes,
    });
    assert.equal(first.state, "applied");
    assert.equal(await ctx.historyCount(), histBefore + 1);

    // Idempotent retry MUST return identical receipt without duplicating History!
    const retry = await invoke(a, "data.apply", {
      rdb,
      requestId,
      dataChanges: changes,
    });
    assert.deepEqual(retry, first);
    assert.equal(await ctx.historyCount(), histBefore + 1);

    assert.deepEqual(
      (
        await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "orig_a5_v2",
        })
      ).rows.map((r) => r.values),
      [{ id: "1", title: "A5", note: "applied-a5" }],
    );
    assert.deepEqual(
      (
        await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "orig_a6_v2",
        })
      ).rows.map((r) => r.values),
      [{ id: "1", title: "A6", parent_id: "10" }],
    );

    // 2. Full rollback on a5 failure (destination table externally created)
    const { wrapChange } = ctx;
    const failA5Add = (
      await invoke(a, "table.alter", {
        rdb,
        branch: "original",
        schema: "public",
        table: "orig_fail_a5",
        includeTargetId: true,
        local_changes: [],
        addColumn: { name: "note", type: "text" },
      })
    ).changes[0];
    const targetF5 = postId();
    const recF5Add = wrapChange(failA5Add, targetF5, 1);
    const failA5Rename = (
      await invoke(a, "table.rename", {
        rdb,
        branch: "original",
        schema: "public",
        table: "orig_fail_a5",
        newName: "orig_fail_a5_v2",
        includeTargetId: true,
        local_changes: [recF5Add],
      })
    ).changes[0];
    const recF5Rename = wrapChange(failA5Rename, targetF5, 2);
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.orig_fail_a5_v2 (id int primary key)`;
    });
    const histBeforeFail5 = await ctx.historyCount();
    const resF5 = await invoke(a, "data.apply", {
      rdb,
      requestId: postId(),
      dataChanges: [recF5Add, recF5Rename],
    });
    assert.equal(resF5.state, "conflicts");
    assert.equal(resF5.conflicts[0].id, recF5Rename.id);
    assert.equal(await ctx.historyCount(), histBeforeFail5);
    // 0 partial apply: orig_fail_a5 MUST NOT have column `note`!
    assert.deepEqual(
      (
        await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "orig_fail_a5",
        })
      ).rows.map((r) => r.values),
      [{ id: "1", title: "F5" }],
    );

    // 3. Full rollback on a6 failure (UNIQUE violation after external row insert)
    const targetF6 = postId();
    const failA6Rename = (
      await invoke(a, "table.rename", {
        rdb,
        branch: "original",
        schema: "public",
        table: "orig_fail_a6",
        newName: "orig_fail_a6_v2",
        includeTargetId: true,
        local_changes: [],
      })
    ).changes[0];
    const recF6Rename = wrapChange(failA6Rename, targetF6, 1);
    const failA6Add = (
      await invoke(a, "table.alter", {
        rdb,
        branch: "original",
        schema: "public",
        table: "orig_fail_a6_v2",
        includeTargetId: true,
        local_changes: [recF6Rename],
        addColumn: {
          name: "uniq_code",
          type: "text",
          nullable: false,
          unique: true,
          defaultValue: "'same'",
        },
      })
    ).changes[0];
    const recF6Add = wrapChange(failA6Add, targetF6, 2);
    // Insert a 2nd row externally so UNIQUE default 'same' fails on apply!
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`insert into public.orig_fail_a6 values (2, 'F6-second')`;
    });
    const histBeforeFail6 = await ctx.historyCount();
    const resF6 = await invoke(a, "data.apply", {
      rdb,
      requestId: postId(),
      dataChanges: [recF6Rename, recF6Add],
    });
    assert.equal(resF6.state, "conflicts");
    assert.equal(resF6.conflicts[0].id, recF6Add.id);
    assert.equal(await ctx.historyCount(), histBeforeFail6);
    // 0 partial apply: orig_fail_a6 still exists under original name and orig_fail_a6_v2 does NOT exist!
    await assert.rejects(
      invoke(b, "table.rows", {
        rdb,
        schema: "public",
        table: "orig_fail_a6_v2",
      }),
      { status: 404 },
    );
    assert.deepEqual(
      (
        await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "orig_fail_a6",
          sort: { column: "id", direction: "asc" },
        })
      ).rows.map((r) => r.values),
      [
        { id: "1", title: "F6" },
        { id: "2", title: "F6-second" },
      ],
    );
  });
});

test("P-283 a5/a6 original verification guards: same-name replacement table, external DDL, destination collision, and post-rename row constraint are never bypassed", async (t) => {
  await withTwoDevices(t, async (ctx) => {
    const { a, b, db, invoke, rdb, branch, devA, track, approve } = ctx;
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.g_repl_a5 (id int primary key, title text)`;
      await tx`insert into public.g_repl_a5 values (1, 'A')`;
      await tx`create table public.g_repl_a6 (id int primary key, title text)`;
      await tx`insert into public.g_repl_a6 values (1, 'A')`;
      await tx`create table public.g_ddl_a5 (id int primary key, title text)`;
      await tx`insert into public.g_ddl_a5 values (1, 'A')`;
      await tx`create table public.g_dest_a6 (id int primary key, title text)`;
      await tx`insert into public.g_dest_a6 values (1, 'A')`;
      await tx`create table public.g_row_a6 (id int primary key, title text)`;
      await tx`insert into public.g_row_a6 values (1, 'A')`;
      await tx`create table public.g_pr_repl (id int primary key, title text)`;
      await tx`insert into public.g_pr_repl values (1, 'A')`;
    });
    await track("public", "g_pr_repl");

    // 1. a5: drop & recreate same-name table between addColumn and table.rename -> 409 conflict
    const r5Add = (
      await invoke(a, "table.alter", {
        rdb,
        branch,
        schema: "public",
        table: "g_repl_a5",
        local_changes: [],
        addColumn: { name: "note", type: "text" },
      })
    ).changes;
    await devA.record(r5Add);
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`drop table public.g_repl_a5`;
      await tx`create table public.g_repl_a5 (id int primary key, title text)`;
      await tx`insert into public.g_repl_a5 values (1, 'A')`;
    });
    await assert.rejects(
      invoke(a, "table.rename", {
        rdb,
        branch,
        schema: "public",
        table: "g_repl_a5",
        newName: "g_repl_a5_v2",
        local_changes: await devA.local(),
      }),
      { code: "conflict", status: 409 },
    );

    // 2. a6: drop & recreate same-name table under destination name between table.rename and addColumn -> 409 conflict
    const r6Ren = (
      await invoke(a, "table.rename", {
        rdb,
        branch,
        schema: "public",
        table: "g_repl_a6",
        newName: "g_repl_a6_v2",
        local_changes: [],
      })
    ).changes;
    await devA.record(r6Ren);
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`drop table public.g_repl_a6`;
      await tx`create table public.g_repl_a6_v2 (id int primary key, title text)`;
    });
    await assert.rejects(
      invoke(a, "table.alter", {
        rdb,
        branch,
        schema: "public",
        table: "g_repl_a6_v2",
        local_changes: await devA.local(),
        addColumn: { name: "note", type: "text" },
      }),
      { code: "conflict", status: 409 },
    );

    // 3. a5: external DDL (new column added externally) between addColumn and table.rename -> 409 conflict
    const d5Add = (
      await invoke(a, "table.alter", {
        rdb,
        branch,
        schema: "public",
        table: "g_ddl_a5",
        local_changes: [],
        addColumn: { name: "note", type: "text" },
      })
    ).changes;
    await devA.record(d5Add);
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`alter table public.g_ddl_a5 add column ext_col text`;
    });
    await assert.rejects(
      invoke(a, "table.rename", {
        rdb,
        branch,
        schema: "public",
        table: "g_ddl_a5",
        newName: "g_ddl_a5_v2",
        local_changes: await devA.local(),
      }),
      { code: "conflict", status: 409 },
    );

    // 4. a6: external creation of destination table name while original still exists -> 409 conflict
    const destRen = (
      await invoke(a, "table.rename", {
        rdb,
        branch,
        schema: "public",
        table: "g_dest_a6",
        newName: "g_dest_a6_v2",
        local_changes: [],
      })
    ).changes;
    await devA.record(destRen);
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.g_dest_a6_v2 (id int primary key)`;
    });
    await assert.rejects(
      invoke(a, "table.alter", {
        rdb,
        branch,
        schema: "public",
        table: "g_dest_a6_v2",
        local_changes: await devA.local(),
        addColumn: { name: "note", type: "text" },
      }),
      { code: "conflict", status: 409 },
    );

    // 5. a6: post-rename row.insert creates 2nd row -> UNIQUE default addColumn MUST fail on calculation!
    await devA.record(
      (
        await invoke(a, "table.rename", {
          rdb,
          branch,
          schema: "public",
          table: "g_row_a6",
          newName: "g_row_a6_v2",
          local_changes: [],
        })
      ).changes,
    );
    await devA.record(
      (
        await invoke(a, "row.insert", {
          rdb,
          branch,
          schema: "public",
          table: "g_row_a6_v2",
          values: { id: "2", title: "B" },
          local_changes: await devA.local(),
        })
      ).changes,
    );
    await assert.rejects(
      invoke(a, "table.alter", {
        rdb,
        branch,
        schema: "public",
        table: "g_row_a6_v2",
        local_changes: await devA.local(),
        addColumn: {
          name: "dup_uniq",
          type: "text",
          nullable: false,
          unique: true,
          defaultValue: "'same'",
        },
      }),
      { code: "invalid_input" },
    );

    // 6. PR checkData & merge reject same-name replacement table (new OID) after upload with 0 partial apply!
    const renPr = (
      await invoke(a, "table.rename", {
        rdb,
        branch,
        schema: "public",
        table: "g_pr_repl",
        newName: "g_pr_repl_v2",
        includeTargetId: true,
        local_changes: [],
      })
    ).changes[0];
    const targetPr = postId();
    const recRenPr = ctx.wrapChange(renPr, targetPr, 1);
    const addPr = (
      await invoke(a, "table.alter", {
        rdb,
        branch,
        schema: "public",
        table: "g_pr_repl_v2",
        includeTargetId: true,
        local_changes: [recRenPr],
        addColumn: { name: "note", type: "text" },
      })
    ).changes[0];
    const recAddPr = ctx.wrapChange(addPr, targetPr, 2);
    const prId = postId();
    await invoke(a, "thread.create", {
      id: prId,
      parentThreadId: branch,
      body: "PR replacement guard",
      pull_request: {
        draft: false,
        title: "Replacement guard",
        data_changes: [recRenPr, recAddPr],
      },
    });
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`drop table public.g_pr_repl`;
      await tx`create table public.g_pr_repl (id int primary key, title text)`;
      await tx`insert into public.g_pr_repl values (1, 'Replaced')`;
    });
    const checked = await invoke(b, "pullRequest.checkData", {
      pullRequestId: prId,
    });
    assert.equal(checked.mergeBlock?.code, "conflicts");
    await approve(prId, 1, b);
    await assert.rejects(
      invoke(b, "pullRequest.merge", {
        pullRequestId: prId,
        expectedDataVersion: 1,
      }),
      { code: "not_mergeable", status: 409 },
    );
    assert.deepEqual(
      (
        await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "g_pr_repl",
        })
      ).rows.map((r) => r.values),
      [{ id: "1", title: "Replaced" }],
    );
  });
});

test("P-283 stacks column and index edits at the renamed table address, rejects the old name, and rebases a conflicting row with an added column", async (t) => {
  await withTwoDevices(t, async (ctx) => {
    const { a, b, db, invoke, rdb, branch, devA, track, approve } = ctx;
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create schema s_u_a7`;
      await tx`create table s_u_a7.t (id int primary key, title text)`;
      await tx`create table public.u_tbl (id int primary key, title text, legacy text)`;
      await tx`insert into public.u_tbl values (1, 'One', 'old')`;
      await tx`create table public.s4_add (id int primary key, name text not null)`;
      await tx`insert into public.s4_add values (1, 'Ada')`;
    });
    const s4Oid = await track("public", "s4_add");

    const addChange = ctx.wrapChange(
      (
        await invoke(a, "table.alter", {
          rdb,
          branch,
          schema: "public",
          table: "u_tbl",
          local_changes: [],
          addColumn: { name: "note", type: "text" },
        })
      ).changes[0],
      postId(),
      1,
    );
    const tableRenameChange = ctx.wrapChange(
      (
        await invoke(a, "table.rename", {
          rdb,
          branch,
          schema: "public",
          table: "u_tbl",
          newName: "u_tbl_v2",
          local_changes: [],
        })
      ).changes[0],
      postId(),
      1,
    );

    // a1: addColumn -> column.rename is supported in the combined hub
    const a1Res = await invoke(a, "table.alter", {
      rdb,
      branch,
      schema: "public",
      table: "u_tbl",
      column: "title",
      newName: "heading",
      local_changes: [addChange],
    });
    assert.equal(a1Res.changes[0]?.after.name, "heading");
    // a3: addColumn -> column.drop is supported in the combined hub
    const a3Res = await invoke(a, "table.alter", {
      rdb,
      branch,
      schema: "public",
      table: "u_tbl",
      dropColumn: "legacy",
      local_changes: [addChange],
    });
    assert.equal(a3Res.changes[0]?.before.column.name, "legacy");
    // table.rename -> column.drop succeeds on NEW name, rejects OLD name with 404
    const dropAfterRename = await invoke(a, "table.alter", {
      rdb,
      branch,
      schema: "public",
      table: "u_tbl_v2",
      dropColumn: "legacy",
      local_changes: [tableRenameChange],
    });
    assert.equal(dropAfterRename.changes[0]?.before.column.name, "legacy");
    await assert.rejects(
      invoke(a, "table.alter", {
        rdb,
        branch,
        schema: "public",
        table: "u_tbl",
        dropColumn: "legacy",
        local_changes: [tableRenameChange],
      }),
      { code: "not_found", status: 404 },
    );
    // addColumn -> table.comment and table.rename + addColumn -> table.comment are both supported
    const addThenComment = await invoke(a, "comment.set", {
      rdb,
      branch,
      schema: "public",
      table: "u_tbl",
      description: "desc",
      local_changes: [addChange],
    });
    assert.equal(addThenComment.changes[0]?.after.description, "desc");
    const renameAddComment = await invoke(a, "comment.set", {
      rdb,
      branch,
      schema: "public",
      table: "u_tbl_v2",
      description: "desc",
      local_changes: [tableRenameChange, addChange],
    });
    assert.equal(renameAddComment.changes[0]?.after.description, "desc");
    // table.rename -> alterColumn succeeds on NEW name
    const alterAfterRename = await invoke(a, "table.alter", {
      rdb,
      branch,
      schema: "public",
      table: "u_tbl_v2",
      column: "title",
      alterColumn: { defaultValue: "'x'" },
      local_changes: [tableRenameChange],
    });
    assert.equal(alterAfterRename.changes[0]?.after.column.defaultValue, "'x'");
    // table.rename -> index.create succeeds on NEW name
    const idxAfterRename = await invoke(a, "index.create", {
      rdb,
      branch,
      schema: "public",
      table: "u_tbl_v2",
      index: "u_tbl_v2_title_idx",
      columns: ["title"],
      local_changes: [tableRenameChange],
    });
    assert.equal(
      idxAfterRename.changes[0]?.after.index.name,
      "u_tbl_v2_title_idx",
    );
    // a7: the schema can be renamed after recording a column addition.
    const addSchemaT = ctx.wrapChange(
      (
        await invoke(a, "table.alter", {
          rdb,
          branch,
          schema: "s_u_a7",
          table: "t",
          local_changes: [],
          addColumn: { name: "note", type: "text" },
        })
      ).changes[0],
      postId(),
      1,
    );
    const schemaRename = await invoke(a, "schema.rename", {
      rdb,
      branch,
      schema: "s_u_a7",
      newName: "s_u_a7_v2",
      local_changes: [addSchemaT],
    });
    assert.equal(schemaRename.changes[0].before.name, "s_u_a7");
    assert.equal(schemaRename.changes[0].after.name, "s_u_a7_v2");

    // S4-1 with table.rename + addColumn + concurrent original cell edit -> rebase -> re-approve -> merge!
    await devA.record(
      (
        await invoke(a, "table.rename", {
          rdb,
          branch,
          schema: "public",
          table: "s4_add",
          newName: "s4_add_v2",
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
          table: "s4_add_v2",
          includeTargetId: true,
          local_changes: await devA.local(),
          addColumn: {
            name: "status",
            type: "text",
            nullable: false,
            defaultValue: "'new'",
          },
        })
      ).changes,
    );
    const p = await invoke(a, "table.rows", {
      rdb,
      branch,
      schema: "public",
      table: "s4_add_v2",
      local_changes: await devA.local(),
      includeEditSource: true,
    });
    const b1 = await invoke(a, "row.beginEdit", {
      rdb,
      branch,
      schema: "public",
      table: "s4_add_v2",
      relationOid: s4Oid,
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
          table: "s4_add_v2",
          relationOid: s4Oid,
          row_key: p.rows[0].rowKey,
          originalRowId: b1.originalRowId,
          before: b1.before,
          values: { name: "Ada-pr", status: "active" },
          local_changes: await devA.local(),
        })
      ).changes,
    );
    const pr = await devA.upload("create_pull_request", {
      body: "S4-1 with renamed table + added column",
      draft: false,
    });
    await approve(pr.requestId, pr.dataVersion, b);

    // Concurrently mutate original cell
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`update public.s4_add set name='Ada-orig' where id=1`;
    });
    const diff = await invoke(b, "dataDiff.get", {
      pullRequestId: pr.requestId,
      rdb,
      schema: "public",
      table: "s4_add_v2",
      includeConflicts: true,
      includeRenames: true,
      includeColumnAdds: true,
    });
    assert.equal(diff.conflicts.length, 1);
    assert.equal(diff.conflicts[0].kind, "update_update");
    assert.ok(diff.conflicts[0].choices.includes("keep_pull_request"));
    assert.equal(diff.conflicts[0].columns[0].name, "name");
    assert.equal(diff.conflicts[0].columns[0].current.text, "Ada-orig");

    const resolved = await invoke(b, "pullRequest.resolveDataConflict", {
      pullRequestId: pr.requestId,
      changeId: diff.conflicts[0].changeId,
      stamp: diff.conflicts[0].stamp,
      expectedDataVersion: pr.dataVersion,
      choice: "keep_pull_request",
    });
    assert.notEqual(resolved.mergeBlock?.code, "conflicts");
    await approve(pr.requestId, resolved.dataVersion, b);
    const merged = await invoke(b, "pullRequest.merge", {
      pullRequestId: pr.requestId,
      expectedDataVersion: resolved.dataVersion,
    });
    assert.equal(merged.state, "merged");
    assert.deepEqual(
      (
        await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "s4_add_v2",
        })
      ).rows.map((r) => r.values),
      [{ id: "1", name: "Ada-pr", status: "active" }],
    );
  });
});
