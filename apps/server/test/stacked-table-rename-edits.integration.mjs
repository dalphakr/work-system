import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { trackOriginalTables } from "@work-system/db/original-row-edits";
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

async function withTwoDevices(t, run) {
  const dirA = await mkdtemp(join(tmpdir(), "stack-ren-edits-a-"));
  const dirB = await mkdtemp(join(tmpdir(), "stack-ren-edits-b-"));
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  let deviceA;
  let deviceB;
  let bindInfoA;
  let bindInfoB;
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
      bindInfoA = { memberId, workspaceId, serverOrigin, sessionCookie };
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
      bindInfoB = {
        memberId: b.id,
        workspaceId: rdb,
        serverOrigin: transport.origin,
        sessionCookie: bCookie,
      };
      process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dirB;
      deviceB = new Runtime();
      await deviceB.parent({
        type: "bind",
        accountId: b.id,
        workspaceId: rdb,
        serverOrigin: transport.origin,
        sessionCookie: bCookie,
      });

      const restartA = async () => {
        deviceA.close();
        process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dirA;
        deviceA = new Runtime();
        await deviceA.parent({
          type: "bind",
          accountId: bindInfoA.memberId,
          workspaceId: bindInfoA.workspaceId,
          serverOrigin: bindInfoA.serverOrigin,
          sessionCookie: bindInfoA.sessionCookie,
        });
      };

      const restartB = async () => {
        deviceB.close();
        process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dirB;
        deviceB = new Runtime();
        await deviceB.parent({
          type: "bind",
          accountId: bindInfoB.memberId,
          workspaceId: bindInfoB.workspaceId,
          serverOrigin: bindInfoB.serverOrigin,
          sessionCookie: bindInfoB.sessionCookie,
        });
      };

      const makeDevice = (who, getDev, targetBranch = branch) => {
        const scope = {
          rdb,
          branch: targetBranch,
          expectedWorkspaceId: rdb,
          expectedMemberId: who.id,
        };
        const snapshot = () => getDev().command("local.data.getChanges", scope);
        const record = async (changes) =>
          getDev().command("local.data.record", {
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
          return getDev().command("local.data.upload", {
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

      const track = async () => {
        const pass = await trackOriginalTables(db.$client);
        assert.equal(pass.skipped.failed, 0);
      };

      const columnsOf = async (qual) =>
        (
          await db.$client`
            select a.attname::text as name,
              pg_catalog.format_type(a.atttypid, a.atttypmod) as type,
              not a.attnotnull as nullable,
              pg_catalog.pg_get_expr(d.adbin, d.adrelid) as def
            from pg_catalog.pg_attribute a
            left join pg_catalog.pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
            where a.attrelid = to_regclass(${qual}) and a.attnum > 0 and not a.attisdropped
            order by a.attnum`
        ).map((r) => [r.name, r.type, r.nullable, r.def]);

      const indexesOf = async (qual) =>
        (
          await db.$client`
            select idx.relname::text as name, i.indisvalid as valid
            from pg_catalog.pg_index i
            join pg_catalog.pg_class idx on idx.oid = i.indexrelid
            where i.indrelid = to_regclass(${qual})
              and not i.indisprimary
            order by idx.relname`
        ).map((r) => [r.name, r.valid]);

      const tableExists = async (qual) =>
        (await db.$client`select to_regclass(${qual})::text as r`)[0]?.r !==
        null;

      const makeTable = async (table, pType = "text") => {
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx.unsafe(`
            create table public.${table} (
              id bigint primary key generated by default as identity,
              name text not null,
              p ${pType},
              q ${pType}
            );
            insert into public.${table}(name, p, q) values
              ('Kim', 'alpha_long_value_1', 'beta_long_value_1'),
              ('Lee', 'alpha_long_value_2', 'beta_long_value_2');
            create index ${table}_p_x on public.${table}(name);
            create index ${table}_q_x on public.${table}(name, id);
          `);
        });
        await track();
      };

      await run({
        ...fixture,
        devA: makeDevice(a, () => deviceA),
        devB: makeDevice(b, () => deviceB),
        authorDeviceFor: (issue) => makeDevice(a, () => deviceA, issue),
        restartA,
        restartB,
        track,
        makeTable,
        columnsOf,
        indexesOf,
        tableExists,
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

test("P-283 renameTable <-> {default, nullable, type, dropColumn, indexCreate, indexDrop}: device restart, old-name 404, 2-member PR v1->v2, Diff, approve, merge, and History", async (t) => {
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
      restartA,
      restartB,
      makeTable,
      columnsOf,
      indexesOf,
      tableExists,
      approve,
      historyCount,
    } = ctx;

    const hist0 = await historyCount();
    const ops = [
      {
        key: "default",
        cmd: "table.alter",
        input: (col) => ({ column: col, alterColumn: { defaultValue: "'x'" } }),
      },
      {
        key: "nullable",
        cmd: "table.alter",
        input: (col) => ({ column: col, alterColumn: { nullable: false } }),
      },
      {
        key: "type",
        cmd: "table.alter",
        input: (col) => ({
          column: col,
          alterColumn: { type: "varchar(8)" },
          retainValues: true,
        }),
      },
      {
        key: "drop_column",
        cmd: "table.alter",
        input: (col) => ({ dropColumn: col }),
      },
      {
        key: "index_create",
        cmd: "index.create",
        input: (col, tname) => ({
          index: `${tname}_${col}_ci`,
          columns: [col],
        }),
      },
      {
        key: "index_drop",
        cmd: "index.drop",
        input: (col, _tname, origName) => ({ index: `${origName}_${col}_x` }),
      },
    ];

    // Create 12 tables: 6 for (op -> renameTable) and 6 for (renameTable -> op),
    // plus 1 multi-step chain table and 1 concurrent 2-member S2 table.
    for (const op of ops) {
      await makeTable(`f_${op.key}`);
      await makeTable(`r_${op.key}`);
    }
    await makeTable("chain_t");
    await makeTable("conc_t");

    // Step 1 (Member A on deviceA): record first half of edits
    for (const op of ops) {
      // Forward: op first on f_<key>
      const f1 = await invoke(a, op.cmd, {
        rdb,
        branch,
        schema: "public",
        table: `f_${op.key}`,
        local_changes: await devA.local(),
        includeTargetId: true,
        ...op.input("p", `f_${op.key}`, `f_${op.key}`),
      });
      await devA.record(f1.changes);

      // Reverse: renameTable first on r_<key> -> r_<key>_v2
      const r1 = await invoke(a, "table.rename", {
        rdb,
        branch,
        schema: "public",
        table: `r_${op.key}`,
        local_changes: await devA.local(),
        includeTargetId: true,
        newName: `r_${op.key}_v2`,
      });
      await devA.record(r1.changes);

      // Old name MUST return 404 for every op after table.rename!
      await assert.rejects(
        invoke(a, op.cmd, {
          rdb,
          branch,
          schema: "public",
          table: `r_${op.key}`,
          local_changes: await devA.local(),
          includeTargetId: true,
          ...op.input("q", `r_${op.key}`, `r_${op.key}`),
        }),
        { code: "not_found", status: 404 },
      );
    }

    // Multi-step chain step 1 on deviceA: default + table.comment + narrow -> renameTable(chain_t -> chain_v2)
    for (const [cmd, extra] of [
      ["table.alter", { column: "p", alterColumn: { defaultValue: "'def'" } }],
      ["comment.set", { description: "Chain description" }],
      [
        "table.alter",
        {
          column: "q",
          alterColumn: { type: "varchar(6)" },
          retainValues: true,
        },
      ],
      ["table.rename", { newName: "chain_v2" }],
    ]) {
      const res = await invoke(a, cmd, {
        rdb,
        branch,
        schema: "public",
        table: "chain_t",
        local_changes: await devA.local(),
        ...(cmd !== "comment.set" && { includeTargetId: true }),
        ...extra,
      });
      await devA.record(res.changes);
    }

    // Concurrent S2: Member A records table.rename(conc_t -> conc_v2) in PR v1
    const concRen = await invoke(a, "table.rename", {
      rdb,
      branch,
      schema: "public",
      table: "conc_t",
      local_changes: await devA.local(),
      includeTargetId: true,
      newName: "conc_v2",
    });
    await devA.record(concRen.changes);

    // Restart Member A's device before uploading PR v1 to verify SQLite persistence!
    await restartA();
    assert.equal((await devA.local()).length, 17);

    // Upload PR v1 from Member A
    const prV1 = await devA.upload("create_pull_request", {
      body: "PR v1: first steps of renameTable stacking",
      title: "Rename table stacked edits",
      draft: false,
    });
    const pullId = prV1.requestId;
    assert.equal((await devA.local()).length, 0);

    // Step 2 (Member B on deviceB): record second half of edits on top of PR v1!
    for (const op of ops) {
      // Forward: renameTable on f_<key> -> f_<key>_v2
      const f2 = await invoke(b, "table.rename", {
        rdb,
        branch,
        schema: "public",
        table: `f_${op.key}`,
        local_changes: await devB.local(),
        includeTargetId: true,
        newName: `f_${op.key}_v2`,
      });
      await devB.record(f2.changes);

      // Reverse: op on NEW name r_<key>_v2
      const r2 = await invoke(b, op.cmd, {
        rdb,
        branch,
        schema: "public",
        table: `r_${op.key}_v2`,
        local_changes: await devB.local(),
        includeTargetId: true,
        ...op.input("q", `r_${op.key}_v2`, `r_${op.key}`),
      });
      await devB.record(r2.changes);
    }

    // Multi-step chain step 2 on deviceB: dropColumn(p) + indexCreate(q) + indexDrop(chain_t_p_x) -> renameTable(chain_v2 -> chain_v3)
    for (const [cmd, tbl, extra] of [
      ["table.alter", "chain_v2", { dropColumn: "p" }],
      ["index.create", "chain_v2", { index: "chain_v2_q_i", columns: ["q"] }],
      ["index.drop", "chain_v2", { index: "chain_t_p_x" }],
      ["table.rename", "chain_v2", { newName: "chain_v3" }],
    ]) {
      const res = await invoke(b, cmd, {
        rdb,
        branch,
        schema: "public",
        table: tbl,
        local_changes: await devB.local(),
        ...(cmd !== "comment.set" && { includeTargetId: true }),
        ...extra,
      });
      await devB.record(res.changes);
    }

    // Concurrent S2 on conc_v2: Member B appends alterColumn + indexCreate on conc_v2
    for (const [cmd, extra] of [
      ["table.alter", { column: "p", alterColumn: { defaultValue: "'c2'" } }],
      ["index.create", { index: "conc_v2_p_i", columns: ["p"] }],
    ]) {
      const res = await invoke(b, cmd, {
        rdb,
        branch,
        schema: "public",
        table: "conc_v2",
        local_changes: await devB.local(),
        ...(cmd !== "comment.set" && { includeTargetId: true }),
        ...extra,
      });
      await devB.record(res.changes);
    }

    // Restart Member B's device before appending PR v2!
    await restartB();
    assert.equal((await devB.local()).length, 18);

    // Append PR v2 from Member B
    await devB.upload("add_to_pull_request", {
      pullRequestId: pullId,
      expectedDataVersion: 1,
    });
    assert.equal((await devB.local()).length, 0);

    // Check Diff & checkData (0 conflicts across all 14 tables!)
    const checked = await invoke(a, "pullRequest.checkData", {
      pullRequestId: pullId,
    });
    assert.equal(checked.dataVersion, 2);
    assert.deepEqual(checked.mergeBlock, { code: "review_required" });
    for (const dbSummary of checked.databases) {
      if (dbSummary.access !== "visible") continue;
      for (const target of dbSummary.targets) {
        assert.equal(
          target.conflictCount,
          0,
          `unexpected conflict on ${target.name}`,
        );
      }
    }

    // Verify Diff returns all stacked edits on chain_t/chain_v3
    const diffChain = await invoke(b, "dataDiff.get", {
      pullRequestId: pullId,
      rdb,
      schema: "public",
      table: "chain_t",
      includeRenames: true,
      includeColumnAlterations: true,
      includeRetainedTypeChanges: true,
      includeColumnDrops: true,
      includeTableIndexes: true,
      includeTableEdits: true,
    });
    assert.equal(diffChain.changes.length, 8);

    // Member B approves PR v2 and Member A merges!
    await approve(pullId, 2, b);
    await invoke(a, "pullRequest.merge", {
      pullRequestId: pullId,
      expectedDataVersion: 2,
    });

    // Verify PG catalog & data for all 12 pairs + chain_v3 + conc_v2
    for (const op of ops) {
      assert.equal(await tableExists(`public.f_${op.key}`), false);
      assert.equal(await tableExists(`public.f_${op.key}_v2`), true);
      assert.equal(await tableExists(`public.r_${op.key}`), false);
      assert.equal(await tableExists(`public.r_${op.key}_v2`), true);
    }
    assert.equal(
      (await columnsOf("public.f_default_v2")).find((c) => c[0] === "p")?.[3],
      "'x'::text",
    );
    assert.equal(
      (await columnsOf("public.r_default_v2")).find((c) => c[0] === "q")?.[3],
      "'x'::text",
    );
    assert.equal(
      (await columnsOf("public.f_nullable_v2")).find((c) => c[0] === "p")?.[2],
      false,
    );
    assert.equal(
      (await columnsOf("public.r_nullable_v2")).find((c) => c[0] === "q")?.[2],
      false,
    );
    assert.equal(
      (await columnsOf("public.f_type_v2")).find((c) => c[0] === "p")?.[1],
      "character varying(8)",
    );
    assert.equal(
      (await columnsOf("public.r_type_v2")).find((c) => c[0] === "q")?.[1],
      "character varying(8)",
    );
    assert.equal(
      (await columnsOf("public.f_drop_column_v2")).some((c) => c[0] === "p"),
      false,
    );
    assert.equal(
      (await columnsOf("public.r_drop_column_v2")).some((c) => c[0] === "q"),
      false,
    );
    assert.ok(
      (await indexesOf("public.f_index_create_v2")).some(
        ([name, valid]) => name === "f_index_create_p_ci" && valid,
      ),
    );
    assert.ok(
      (await indexesOf("public.r_index_create_v2")).some(
        ([name, valid]) => name === "r_index_create_v2_q_ci" && valid,
      ),
    );
    assert.equal(
      (await indexesOf("public.f_index_drop_v2")).some(
        ([name]) => name === "f_index_drop_p_x",
      ),
      false,
    );
    assert.equal(
      (await indexesOf("public.r_index_drop_v2")).some(
        ([name]) => name === "r_index_drop_q_x",
      ),
      false,
    );

    // Verify chain_v3
    assert.equal(await tableExists("public.chain_t"), false);
    assert.equal(await tableExists("public.chain_v2"), false);
    assert.equal(await tableExists("public.chain_v3"), true);
    assert.deepEqual(
      (await columnsOf("public.chain_v3")).map(([name, type]) => [name, type]),
      [
        ["id", "bigint"],
        ["name", "text"],
        ["q", "character varying(6)"],
      ],
    );
    assert.equal(
      (
        await db.$client`select obj_description('public.chain_v3'::regclass) as d`
      )[0]?.d,
      "Chain description",
    );
    assert.deepEqual(await indexesOf("public.chain_v3"), [
      ["chain_t_q_x", true],
      ["chain_v2_q_i", true],
    ]);

    // Verify conc_v2
    assert.equal(await tableExists("public.conc_v2"), true);
    assert.equal(
      (await columnsOf("public.conc_v2")).find((c) => c[0] === "p")?.[3],
      "'c2'::text",
    );
    assert.ok(
      (await indexesOf("public.conc_v2")).some(
        ([name, valid]) => name === "conc_v2_p_i" && valid,
      ),
    );

    assert.equal(await historyCount(), hist0 + 1);
  });
});

test("P-283 narrow indexed column: Issue PR + Revert + rebuilt-index drop + renameTable combination + retained unique, expression and partial indexes", async (t) => {
  await withTwoDevices(t, async (ctx) => {
    const {
      a,
      b,
      db,
      invoke,
      rdb,
      branch,
      devA,
      restartA,
      track,
      columnsOf,
      indexesOf,
      approve,
      historyCount,
    } = ctx;

    // Create tables with ordinary, composite, unique, expression, and partial indexes
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx.unsafe(`
        create table public.idx_narrow (
          id bigint primary key generated by default as identity,
          name text not null,
          p varchar(40),
          q varchar(40)
        );
        insert into public.idx_narrow(name, p, q) values
          ('Kim', '0123456789abcdefghij_LONG_1', 'q_value_long_1234567890'),
          ('Lee', '0123456789abcdefghij_LONG_2', 'q_value_long_0987654321');
        create index idx_narrow_p_i on public.idx_narrow(p);
        create index idx_narrow_pq_i on public.idx_narrow(p, name);
        create index idx_narrow_q_drop_i on public.idx_narrow(q);
        alter table public.idx_narrow add constraint idx_narrow_unique unique(name,p);
        create unique index idx_narrow_partial on public.idx_narrow(lower(name), p) where length(p)>12;
        create index idx_narrow_expr on public.idx_narrow(lower(p));

        create table public.idx_guarded (
          id bigint primary key generated by default as identity,
          u varchar(40),
          e varchar(40),
          w varchar(40)
        );
        insert into public.idx_guarded(u, e, w) values
          ('same_prefix_11111', 'ExprOne', 'part1'),
          ('same_prefix_22222', 'ExprTwo', 'part2');
        create unique index idx_guarded_u_uq on public.idx_guarded(u desc nulls last) include(e) nulls not distinct;
        create index idx_guarded_e_expr on public.idx_guarded(lower(e));
        create unique index idx_guarded_w_part on public.idx_guarded(w) where length(w)>3;
        create index idx_guarded_e_div on public.idx_guarded(e) where 1/(length(e)-3)>0;
      `);
    });
    await track();

    const narrowGuarded = (column, width) =>
      invoke(a, "table.alter", {
        rdb,
        branch,
        schema: "public",
        table: "idx_guarded",
        local_changes: [],
        column,
        alterColumn: { type: `varchar(${width})` },
        retainValues: true,
      });
    await assert.rejects(narrowGuarded("u", 10), {
      code: "invalid_input",
      message:
        'Narrowing this column would create duplicate values for "idx_guarded_u_uq".',
    });
    for (const column of ["u", "e", "w"]) {
      const result = await narrowGuarded(column, 15);
      assert.equal(result.changes[0].keptValues.kind, "rows");
    }
    // The duplicate shortened keys are outside the partial index.
    assert.equal((await narrowGuarded("w", 1)).changes.length, 1);
    await assert.rejects(narrowGuarded("e", 3), {
      code: "invalid_input",
      message:
        'Index "idx_guarded_e_div" cannot be rebuilt with the narrowed column values.',
    });
    // dropColumn on indexed column MUST still be rejected
    await assert.rejects(
      invoke(a, "table.alter", {
        rdb,
        branch,
        schema: "public",
        table: "idx_narrow",
        local_changes: [],
        dropColumn: "p",
      }),
      {
        code: "invalid_input",
        message: "The column and its row keys must support value retention.",
      },
    );

    // 1. Narrow indexed column `p` (with BOTH single + composite B-tree indexes!) on Issue branch
    const n1 = await invoke(a, "table.alter", {
      rdb,
      branch,
      schema: "public",
      table: "idx_narrow",
      local_changes: await devA.local(),
      includeTargetId: true,
      column: "p",
      alterColumn: { type: "varchar(20)" },
      retainValues: true,
    });
    assert.equal(n1.changes[0].keptValues.kind, "rows");
    assert.deepEqual(
      n1.changes[0].keptValues.rows.map((r) => r.values.p),
      ["0123456789abcdefghij_LONG_1", "0123456789abcdefghij_LONG_2"],
    );
    await devA.record(n1.changes);
    await restartA();

    // Upload PR, approve, merge
    const pr1 = await devA.upload("create_pull_request", {
      body: "Narrow indexed column p",
      title: "Narrow indexed column",
      draft: false,
    });
    const hist0 = await historyCount();
    const check1 = await invoke(b, "pullRequest.checkData", {
      pullRequestId: pr1.requestId,
    });
    assert.deepEqual(check1.mergeBlock, { code: "review_required" });
    await approve(pr1.requestId, 1, b);
    const addCollision = () =>
      db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`insert into public.idx_narrow(name,p,q) values ('Kim','0123456789abcdefghij_extra','extra')`;
      });
    const removeCollision = () =>
      db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`delete from public.idx_narrow where q='extra'`;
      });
    await addCollision();
    const blocked = await invoke(b, "pullRequest.checkData", {
      pullRequestId: pr1.requestId,
    });
    assert.equal(blocked.mergeBlock?.code, "conflicts");
    await assert.rejects(
      invoke(a, "pullRequest.merge", {
        pullRequestId: pr1.requestId,
        expectedDataVersion: 1,
      }),
      { code: "not_mergeable", status: 409 },
    );
    assert.equal(
      (await columnsOf("public.idx_narrow")).find((c) => c[0] === "p")?.[1],
      "character varying(40)",
    );
    assert.equal(await historyCount(), hist0);
    await removeCollision();
    await invoke(a, "pullRequest.merge", {
      pullRequestId: pr1.requestId,
      expectedDataVersion: 1,
    });

    // Verify PG: type narrowed, values truncated, AND both indexes still exist & valid!
    assert.equal(
      (await columnsOf("public.idx_narrow")).find((c) => c[0] === "p")?.[1],
      "character varying(20)",
    );
    assert.deepEqual(
      (
        await db.$client`select p::text as p from public.idx_narrow order by id`
      ).map((r) => r.p),
      ["0123456789abcdefghij", "0123456789abcdefghij"],
    );
    assert.deepEqual(await indexesOf("public.idx_narrow"), [
      ["idx_narrow_expr", true],
      ["idx_narrow_p_i", true],
      ["idx_narrow_partial", true],
      ["idx_narrow_pq_i", true],
      ["idx_narrow_q_drop_i", true],
      ["idx_narrow_unique", true],
    ]);
    assert.equal(await historyCount(), hist0 + 1);

    // Restore the retained values through a separately reviewed Issue.
    const historyEntry = (await invoke(a, "dataHistory.list", { rdb }))
      .items[0];
    const restoreIssue = postId();
    await db.insert(threads).values({
      id: restoreIssue,
      rootId: restoreIssue,
      isPrivate: false,
      path: [],
      authorId: a.id,
      channelId: ctx.channelId,
      body: "Restore indexed column values",
    });
    await db.insert(projectIssues).values({
      threadId: restoreIssue,
      projectId: ctx.projectId,
      number: 2,
      title: "Restore indexed column values",
      branch: "flow-2",
    });
    const revertCalc = await invoke(a, "dataHistory.revert", {
      id: historyEntry.id,
      branch: restoreIssue,
      local_changes: [],
      includeRetainedTypeChanges: true,
    });
    assert.deepEqual(revertCalc.conflicts, []);
    assert.equal(revertCalc.changes.length, 1);
    const restoreDevice = ctx.authorDeviceFor(restoreIssue);
    await restoreDevice.record(revertCalc.changes);
    const restorePR = await restoreDevice.upload("create_pull_request", {
      title: "Restore indexed values",
      body: "Restore full values",
      draft: false,
    });
    await approve(restorePR.requestId, 1, b);
    const restored = await invoke(a, "pullRequest.merge", {
      pullRequestId: restorePR.requestId,
      expectedDataVersion: 1,
    });
    assert.equal(restored.state, "merged");

    // Verify PG after Revert: type back to varchar(40), full un-truncated values restored, indexes still valid!
    assert.equal(
      (await columnsOf("public.idx_narrow")).find((c) => c[0] === "p")?.[1],
      "character varying(40)",
    );
    assert.deepEqual(
      (
        await db.$client`select p::text as p from public.idx_narrow order by id`
      ).map((r) => r.p),
      ["0123456789abcdefghij_LONG_1", "0123456789abcdefghij_LONG_2"],
    );
    assert.deepEqual(await indexesOf("public.idx_narrow"), [
      ["idx_narrow_expr", true],
      ["idx_narrow_p_i", true],
      ["idx_narrow_partial", true],
      ["idx_narrow_pq_i", true],
      ["idx_narrow_q_drop_i", true],
      ["idx_narrow_unique", true],
    ]);

    // 3. Stacked: narrow indexed q -> indexDrop(idx_narrow_q_drop_i) (rebuilt index OID!)
    //    -> table.rename(idx_narrow -> idx_narrow_v2) -> indexCreate on p -> narrow p!
    await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
    const directScope = { rdb, branch: "original", schema: "public" };
    let seq = 0;
    const targetId = postId();
    const staged = [];
    const pushCalc = async (cmd, table, extra) => {
      const { branch: _b, ...c } = (
        await invoke(a, cmd, {
          ...directScope,
          table,
          local_changes: staged,
          includeTargetId: true,
          ...extra,
        })
      ).changes[0];
      staged.push({
        ...c,
        id: postId(),
        targetId,
        seq: ++seq,
        version: 1,
        recordedBy: a.id,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
      });
    };
    await pushCalc("table.alter", "idx_narrow", {
      column: "q",
      alterColumn: { type: "varchar(10)" },
      retainValues: true,
    });
    await pushCalc("index.drop", "idx_narrow", {
      index: "idx_narrow_q_drop_i",
    });
    await pushCalc("table.rename", "idx_narrow", { newName: "idx_narrow_v2" });
    await pushCalc("index.create", "idx_narrow_v2", {
      index: "idx_narrow_v2_p_extra",
      columns: ["p"],
    });
    await pushCalc("table.alter", "idx_narrow_v2", {
      column: "p",
      alterColumn: { type: "varchar(12)" },
      retainValues: true,
    });
    const historyBeforeApply = await historyCount();
    await addCollision();
    const rejected = await invoke(a, "data.apply", {
      rdb,
      requestId: postId(),
      dataChanges: staged,
    });
    assert.equal(rejected.state, "conflicts");
    assert.equal(await historyCount(), historyBeforeApply);
    assert.equal(
      (await columnsOf("public.idx_narrow")).find((c) => c[0] === "q")?.[1],
      "character varying(40)",
    );
    await removeCollision();
    const apply = { rdb, requestId: postId(), dataChanges: staged };
    const stackedApply = await invoke(a, "data.apply", apply);
    const retry = await invoke(a, "data.apply", apply);
    assert.equal(retry.history.id, stackedApply.history.id);
    assert.equal(await historyCount(), historyBeforeApply + 1);
    assert.equal(stackedApply.state, "applied");
    assert.equal(
      (await columnsOf("public.idx_narrow_v2")).find((c) => c[0] === "q")?.[1],
      "character varying(10)",
    );
    assert.equal(
      (await columnsOf("public.idx_narrow_v2")).find((c) => c[0] === "p")?.[1],
      "character varying(12)",
    );
    assert.deepEqual(await indexesOf("public.idx_narrow_v2"), [
      ["idx_narrow_expr", true],
      ["idx_narrow_p_i", true],
      ["idx_narrow_partial", true],
      ["idx_narrow_pq_i", true],
      ["idx_narrow_unique", true],
      ["idx_narrow_v2_p_extra", true],
    ]);
  });
});

test("P-283 Original Apply (require_review: false): idempotent retry, 0 partial apply on failure, same-name swap, external DDL, and name collision guards", async (t) => {
  await withTwoDevices(t, async (ctx) => {
    const {
      a,
      db,
      invoke,
      rdb,
      makeTable,
      columnsOf,
      indexesOf,
      tableExists,
      historyCount,
    } = ctx;

    await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });

    const wrap = (change, targetId, seq) => {
      const { branch: _b, ...rest } = change;
      return {
        ...rest,
        id: postId(),
        targetId,
        seq,
        version: 1,
        recordedBy: a.id,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
      };
    };

    // 1. Original Apply + idempotent retry (same requestId, no duplicate History)
    await makeTable("idem_t");
    const idemTarget = postId();
    const idem1 = wrap(
      (
        await invoke(a, "table.rename", {
          rdb,
          branch: "original",
          schema: "public",
          table: "idem_t",
          local_changes: [],
          newName: "idem_t_v2",
        })
      ).changes[0],
      idemTarget,
      1,
    );
    const idem2 = wrap(
      (
        await invoke(a, "table.alter", {
          rdb,
          branch: "original",
          schema: "public",
          table: "idem_t_v2",
          local_changes: [idem1],
          column: "p",
          alterColumn: { defaultValue: "'idem'" },
        })
      ).changes[0],
      idemTarget,
      2,
    );
    const idem3 = wrap(
      (
        await invoke(a, "index.create", {
          rdb,
          branch: "original",
          schema: "public",
          table: "idem_t_v2",
          local_changes: [idem1, idem2],
          index: "idem_t_v2_p_i",
          columns: ["p"],
        })
      ).changes[0],
      idemTarget,
      3,
    );

    const histBeforeIdem = await historyCount();
    const reqId = postId();
    const firstReceipt = await invoke(a, "data.apply", {
      rdb,
      requestId: reqId,
      dataChanges: [idem1, idem2, idem3],
    });
    assert.equal(firstReceipt.state, "applied");
    const retryReceipt = await invoke(a, "data.apply", {
      rdb,
      requestId: reqId,
      dataChanges: [idem1, idem2, idem3],
    });
    assert.equal(retryReceipt.state, "applied");
    assert.equal(retryReceipt.history.id, firstReceipt.history.id);
    assert.equal(await historyCount(), histBeforeIdem + 1);
    assert.equal(await tableExists("public.idem_t_v2"), true);
    assert.equal(
      (await columnsOf("public.idem_t_v2")).find((c) => c[0] === "p")?.[3],
      "'idem'::text",
    );

    // 2. Failure rollback (0 partial apply): destination table preempted externally before data.apply
    await makeTable("rb_fwd");
    const rbFwdTarget = postId();
    const rbFwd1 = wrap(
      (
        await invoke(a, "table.alter", {
          rdb,
          branch: "original",
          schema: "public",
          table: "rb_fwd",
          local_changes: [],
          column: "p",
          alterColumn: { defaultValue: "'should_rollback'" },
        })
      ).changes[0],
      rbFwdTarget,
      1,
    );
    const rbFwd2 = wrap(
      (
        await invoke(a, "table.rename", {
          rdb,
          branch: "original",
          schema: "public",
          table: "rb_fwd",
          local_changes: [rbFwd1],
          newName: "rb_fwd_taken",
        })
      ).changes[0],
      rbFwdTarget,
      2,
    );
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.rb_fwd_taken (id int primary key)`;
    });
    const histBeforeRb = await historyCount();
    const rbFwdRes = await invoke(a, "data.apply", {
      rdb,
      requestId: postId(),
      dataChanges: [rbFwd1, rbFwd2],
    });
    assert.equal(rbFwdRes.state, "conflicts");
    assert.equal(await historyCount(), histBeforeRb);
    assert.equal(await tableExists("public.rb_fwd"), true);
    assert.equal(
      (await columnsOf("public.rb_fwd")).find((c) => c[0] === "p")?.[3],
      null,
    );

    // 3. Failure rollback (0 partial apply): table.rename -> index.create where index name is preempted externally
    await makeTable("rb_rev");
    const rbRevTarget = postId();
    const rbRev1 = wrap(
      (
        await invoke(a, "table.rename", {
          rdb,
          branch: "original",
          schema: "public",
          table: "rb_rev",
          local_changes: [],
          newName: "rb_rev_v2",
        })
      ).changes[0],
      rbRevTarget,
      1,
    );
    const rbRev2 = wrap(
      (
        await invoke(a, "index.create", {
          rdb,
          branch: "original",
          schema: "public",
          table: "rb_rev_v2",
          local_changes: [rbRev1],
          index: "rb_rev_taken_idx",
          columns: ["p"],
        })
      ).changes[0],
      rbRevTarget,
      2,
    );
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.rb_rev_taken_idx (id int primary key)`;
    });
    const rbRevRes = await invoke(a, "data.apply", {
      rdb,
      requestId: postId(),
      dataChanges: [rbRev1, rbRev2],
    });
    assert.equal(rbRevRes.state, "conflicts");
    assert.equal(await historyCount(), histBeforeRb);
    assert.equal(await tableExists("public.rb_rev"), true);
    assert.equal(await tableExists("public.rb_rev_v2"), false);

    // 4. Same-name table swap (new OID) -> 409 on next edit AND conflicts (0 partial apply) on data.apply
    await makeTable("swap_t");
    const swapTarget = postId();
    const swap1 = wrap(
      (
        await invoke(a, "table.alter", {
          rdb,
          branch: "original",
          schema: "public",
          table: "swap_t",
          local_changes: [],
          column: "p",
          alterColumn: { nullable: false },
        })
      ).changes[0],
      swapTarget,
      1,
    );
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`drop table public.swap_t`;
      await tx`create table public.swap_t (id bigint primary key generated by default as identity, name text not null, p text, q text)`;
    });
    await assert.rejects(
      invoke(a, "table.rename", {
        rdb,
        branch: "original",
        schema: "public",
        table: "swap_t",
        local_changes: [swap1],
        newName: "swap_t_v2",
      }),
      { code: "conflict", status: 409 },
    );

    // 5. External DDL between alterColumn and table.rename -> 409
    await makeTable("ext_ddl_t");
    const extTarget = postId();
    const ext1 = wrap(
      (
        await invoke(a, "table.alter", {
          rdb,
          branch: "original",
          schema: "public",
          table: "ext_ddl_t",
          local_changes: [],
          column: "p",
          alterColumn: { defaultValue: "'a'" },
        })
      ).changes[0],
      extTarget,
      1,
    );
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`alter table public.ext_ddl_t add column rogue text`;
    });
    await assert.rejects(
      invoke(a, "table.rename", {
        rdb,
        branch: "original",
        schema: "public",
        table: "ext_ddl_t",
        local_changes: [ext1],
        newName: "ext_ddl_t_v2",
      }),
      { code: "conflict", status: 409 },
    );

    // 6. Relation name collision between index.create and table.rename (both orders rejected!)
    await makeTable("coll_t");
    const collTarget = postId();
    const collIdx = wrap(
      (
        await invoke(a, "index.create", {
          rdb,
          branch: "original",
          schema: "public",
          table: "coll_t",
          local_changes: [],
          index: "coll_shared_name",
          columns: ["p"],
        })
      ).changes[0],
      collTarget,
      1,
    );
    await assert.rejects(
      invoke(a, "table.rename", {
        rdb,
        branch: "original",
        schema: "public",
        table: "coll_t",
        local_changes: [collIdx],
        newName: "coll_shared_name",
      }),
      { code: "conflict", status: 409 },
    );
    const collRen = wrap(
      (
        await invoke(a, "table.rename", {
          rdb,
          branch: "original",
          schema: "public",
          table: "coll_t",
          local_changes: [],
          newName: "coll_shared_name",
        })
      ).changes[0],
      collTarget,
      1,
    );
    await assert.rejects(
      invoke(a, "index.create", {
        rdb,
        branch: "original",
        schema: "public",
        table: "coll_shared_name",
        local_changes: [collRen],
        index: "coll_shared_name",
        columns: ["p"],
      }),
      { code: "invalid_input" },
    );
    assert.deepEqual(
      (await indexesOf("public.coll_t")).map(([n]) => n),
      ["coll_t_p_x", "coll_t_q_x"],
    );
  });
});
