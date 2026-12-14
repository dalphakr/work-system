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
import { postId } from "../../local/src/post-id.ts";
import { Runtime } from "../../local/src/runtime.ts";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function withTwoMembers(t, run) {
  const dirA = await mkdtemp(join(tmpdir(), "rbc-int-a-"));
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  let deviceA;
  t.after(async () => {
    deviceA?.close();
    if (old === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = old;
    await rm(dirA, { recursive: true, force: true });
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
      const { a, b, db, invoke, rdb, projectId, channelId } = fixture;
      const pg = db.$client;
      const uuid7 = async () => (await pg`select uuidv7()::text as id`)[0].id;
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
      let issueNum = 800;
      const createIssue = async (title) => {
        const id = await uuid7();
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
          branch: `rbc-${issueNum}`,
          status: "open",
        });
        return id;
      };
      const makeDevice = (targetBranch) => {
        const scope = {
          rdb,
          branch: targetBranch,
          expectedWorkspaceId: rdb,
          expectedMemberId: a.id,
        };
        const snapshot = () => deviceA.command("local.data.getChanges", scope);
        const local = async () => (await snapshot()).changes;
        const record = async (changes) => {
          const snap = await snapshot();
          return deviceA.command("local.data.record", {
            ...scope,
            requestId: postId(),
            baseHash: snap.hash,
            changes,
          });
        };
        const upload = async (title = "Data PR") => {
          const s = await snapshot();
          const res = await deviceA.command("local.data.upload", {
            ...scope,
            baseHash: s.hash,
            targetIds: [...new Set(s.changes.map((c) => c.targetId))],
            destination: "create_pull_request",
            title,
            body: title,
            draft: false,
          });
          return { ...res, pullRequestId: res.pullRequestId ?? res.requestId };
        };
        const apply = async (requestId = postId(), retryOnly = false) => {
          if (retryOnly) {
            return deviceA.command("local.data.apply", {
              ...scope,
              branch: "original",
              requestId,
            });
          }
          const s = await snapshot();
          return deviceA.command("local.data.apply", {
            ...scope,
            branch: "original",
            requestId,
            baseHash: s.hash,
            targetIds: [...new Set(s.changes.map((c) => c.targetId))],
          });
        };
        return { scope, snapshot, local, record, upload, apply };
      };
      const approve = async (pullRequestId, dataVersion = 1) =>
        invoke(b, "thread.create", {
          id: await uuid7(),
          parentThreadId: pullRequestId,
          body: "Approved",
          visibility: "public",
          review: { verdict: "approve", data_version: dataVersion },
        });
      const columnsOf = async (table) =>
        Array.from(
          await pg`select attname as name, format_type(atttypid,atttypmod) as type, attnotnull as notnull, attidentity as identity, pg_get_expr(adbin,adrelid) as def
            from pg_attribute left join pg_attrdef on adrelid=attrelid and adnum=attnum
            where attrelid=${`public.${table}`}::regclass and attnum>0 and not attisdropped order by attnum`,
          (r) => ({
            name: r.name,
            type: r.type,
            notnull: r.notnull,
            identity: r.identity,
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
      const historyCount = async () =>
        (await invoke(b, "dataHistory.list", { rdb })).items.length;

      const uiUpdateRow = async (branchId, dev, table, idValue, values) => {
        const page = await invoke(a, "table.rows", {
          rdb,
          branch: branchId,
          local_changes: await dev.local(),
          schema: "public",
          table,
          includeEditSource: true,
        });
        const row = page.rows.find((r) => r.values.id === String(idValue));
        assert.ok(row, `row id=${idValue} not found in ${table}`);
        const begin = await invoke(a, "row.beginEdit", {
          rdb,
          branch: branchId,
          local_changes: await dev.local(),
          schema: "public",
          table,
          relationOid: page.relationOid,
          row_key: row.rowKey,
          editStamp: row.editStamp,
        });
        const upd = await invoke(a, "row.update", {
          rdb,
          branch: branchId,
          local_changes: await dev.local(),
          schema: "public",
          table,
          relationOid: page.relationOid,
          row_key: row.rowKey,
          originalRowId: begin.originalRowId,
          insertChangeId: begin.insertChangeId,
          before: begin.before,
          values,
        });
        await dev.record(upd.changes);
        return upd;
      };

      const uiDeleteRow = async (branchId, dev, table, idValue) => {
        const page = await invoke(a, "table.rows", {
          rdb,
          branch: branchId,
          local_changes: await dev.local(),
          schema: "public",
          table,
          includeEditSource: true,
        });
        const row = page.rows.find((r) => r.values.id === String(idValue));
        assert.ok(row, `row id=${idValue} not found in ${table}`);
        const begin = await invoke(a, "row.beginEdit", {
          rdb,
          branch: branchId,
          local_changes: await dev.local(),
          schema: "public",
          table,
          relationOid: page.relationOid,
          row_key: row.rowKey,
          editStamp: row.editStamp,
        });
        const del = await invoke(a, "row.delete", {
          rdb,
          branch: branchId,
          local_changes: await dev.local(),
          schema: "public",
          table,
          relationOid: page.relationOid,
          row_key: row.rowKey,
          originalRowId: begin.originalRowId,
          insertChangeId: begin.insertChangeId,
          before: begin.before,
        });
        await dev.record(del.changes);
        return del;
      };

      await run({
        ...fixture,
        pg,
        uuid7,
        track,
        createIssue,
        makeDevice,
        approve,
        columnsOf,
        indexesOf,
        historyCount,
        uiUpdateRow,
        uiDeleteRow,
      });
    },
    true,
  );
}

test("P-285 + #2061 + P-283: post-backfill row update/delete, conflicts, FK/index/timeline, legacy/keyless, and DV-09 10,000/10,001 boundary", async (t) => {
  await withTwoMembers(
    t,
    async ({
      a,
      b,
      db,
      pg,
      invoke,
      rdb,
      track,
      createIssue,
      makeDevice,
      approve,
      columnsOf,
      indexesOf,
      historyCount,
      uiUpdateRow,
      uiDeleteRow,
    }) => {
      await pg.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c.unsafe(`
          create table public.customers (id bigint primary key, name text not null);
          insert into public.customers values (7, 'Acme'), (8, 'Beta');
          create table public.s1_orders (id bigint primary key, label text not null, memo text not null);
          insert into public.s1_orders values (1, 'one', 'm1'), (2, 'two', 'm2'), (3, 'three', 'm3');
          create table public.s2_tokens (id bigint primary key, label text not null, memo text not null);
          insert into public.s2_tokens values (1, 'alpha', 'm1'), (2, 'beta', 'm2'), (3, 'gamma', 'm3');
          create table public.s3_orig (id bigint primary key, label text not null, memo text not null);
          insert into public.s3_orig values (1, 'orig-1', 'm1'), (2, 'orig-2', 'm2'), (3, 'orig-3', 'm3');
          create table public.s4_reinsert_upd (id bigint primary key, label text not null);
          insert into public.s4_reinsert_upd values (1, 'one'), (2, 'two');
          create table public.s4_reinsert_del (id bigint primary key, label text not null);
          insert into public.s4_reinsert_del values (1, 'one'), (2, 'two');
          create table public.s4_cell_upd (id bigint primary key, label text not null);
          insert into public.s4_cell_upd values (1, 'one'), (2, 'two');
          create table public.s4_cell_del (id bigint primary key, label text not null);
          insert into public.s4_cell_del values (1, 'one'), (2, 'two');
          create table public.s4_orig_conflict (id bigint primary key, label text not null);
          insert into public.s4_orig_conflict values (1, 'one'), (2, 'two');
          create table public.s5_combo (id bigint primary key, label text not null);
          insert into public.s5_combo values (1, 'one'), (2, 'two'), (3, 'three');
          create index s5_combo_label_idx on public.s5_combo using btree (label);
          create table public.s5_fk_fail (id bigint primary key, label text not null);
          insert into public.s5_fk_fail values (1, 'one'), (2, 'two');
          create index s5_fk_fail_label_idx on public.s5_fk_fail using btree (label);
          create table public.s5_timeline (id bigint primary key, label text not null);
          insert into public.s5_timeline values (1, 'one'), (2, 'two'), (3, 'three');
          create table public.s6_legacy_nonempty (id bigint primary key, label text not null);
          insert into public.s6_legacy_nonempty values (1, 'one');
          create table public.s6_legacy_empty (id bigint primary key, label text not null);
          create table public.s6_keyless_empty (label text not null);
          create table public.s6_keyless_rows (label text not null);
          insert into public.s6_keyless_rows values ('row-1');
        `);
      });
      for (const tbl of [
        "customers",
        "s1_orders",
        "s2_tokens",
        "s3_orig",
        "s4_reinsert_upd",
        "s4_reinsert_del",
        "s4_cell_upd",
        "s4_cell_del",
        "s4_orig_conflict",
        "s5_combo",
        "s5_fk_fail",
        "s5_timeline",
        "s6_legacy_nonempty",
        "s6_legacy_empty",
      ]) {
        await track("public", tbl);
      }

      // =====================================================================
      // S1: Issue PR — identity + UI update + UI delete + UI insert + SQL update
      // =====================================================================
      {
        const histBefore = await historyCount();
        const issueId = await createIssue("S1 identity + post-add row edits");
        const dev = makeDevice(issueId);
        const addSeq = await invoke(a, "table.alter", {
          rdb,
          branch: issueId,
          local_changes: await dev.local(),
          schema: "public",
          table: "s1_orders",
          addColumn: {
            name: "seq_id",
            type: "bigint",
            nullable: false,
            defaultValue: "generated by default as identity",
          },
        });
        await dev.record(addSeq.changes);
        await uiUpdateRow(issueId, dev, "s1_orders", 1, { label: "one-ui" });
        await uiDeleteRow(issueId, dev, "s1_orders", 2);
        const ins = await invoke(a, "row.insert", {
          rdb,
          branch: issueId,
          local_changes: await dev.local(),
          schema: "public",
          table: "s1_orders",
          values: { id: "4", label: "four", memo: "m4" },
        });
        assert.equal(ins.changes[0].after.seq_id.text, "4");
        await dev.record(ins.changes);
        const sqlUpd = await invoke(a, "data.execute", {
          rdb,
          branch: issueId,
          query_id: postId(),
          local_changes: await dev.local(),
          sql: "update public.s1_orders set label = 'three-sql' where seq_id = 3",
        });
        assert.equal(sqlUpd.changes.length, 1);
        await dev.record(sqlUpd.changes);

        const aRows = await invoke(a, "table.rows", {
          rdb,
          branch: issueId,
          local_changes: await dev.local(),
          schema: "public",
          table: "s1_orders",
          sort: { column: "id", direction: "asc" },
        });
        assert.deepEqual(
          aRows.rows.map((r) => [
            r.values.id,
            r.values.label,
            r.values.seq_id,
            r.branch_status,
          ]),
          [
            ["1", "one-ui", "1", "modified"],
            ["2", "two", "2", "deleted"],
            ["3", "three-sql", "3", "modified"],
            ["4", "four", "4", "added"],
          ],
        );

        const uploaded = await dev.upload("S1 identity PR");
        const pullId = uploaded.pullRequestId;
        const bRows = await invoke(b, "table.rows", {
          rdb,
          branch: issueId,
          local_changes: [],
          schema: "public",
          table: "s1_orders",
          sort: { column: "id", direction: "asc" },
        });
        assert.deepEqual(
          bRows.rows.map((r) => [
            r.values.id,
            r.values.label,
            r.values.seq_id,
            r.branch_status,
          ]),
          aRows.rows.map((r) => [
            r.values.id,
            r.values.label,
            r.values.seq_id,
            r.branch_status,
          ]),
        );

        const summary = await invoke(b, "pullRequest.getDataChanges", {
          pullRequestId: pullId,
          includeConflicts: true,
        });
        const target = summary.databases[0].targets[0];
        assert.equal(target.conflictCount, 0);
        const diff = await invoke(b, "dataDiff.get", {
          pullRequestId: pullId,
          rdb,
          schema: "public",
          table: "s1_orders",
          includeColumnAdds: true,
          includeConflicts: true,
        });
        assert.equal(diff.conflicts?.length ?? 0, 0);
        const checkBefore = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pullId,
        });
        assert.equal(checkBefore.databases[0].targets[0].conflictCount, 0);

        await approve(pullId, summary.dataVersion);
        const checkAfter = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pullId,
        });
        assert.equal(checkAfter.mergeBlock, null);
        const merged = await invoke(b, "pullRequest.merge", {
          pullRequestId: pullId,
          expectedDataVersion: summary.dataVersion,
        });
        assert.equal(merged.state, "merged");
        // Idempotent retry
        const retry = await invoke(b, "pullRequest.merge", {
          pullRequestId: pullId,
          expectedDataVersion: summary.dataVersion,
        });
        assert.equal(retry.applyId, merged.applyId);

        const origRows = await pg`
          select id::text as id, label, seq_id::text as seq_id
          from public.s1_orders order by id`;
        // Surviving rows keep exact confirmed values 1, 3, 4 (no renumbering!)
        assert.deepEqual(
          origRows.map((r) => [r.id, r.label, r.seq_id]),
          [
            ["1", "one-ui", "1"],
            ["3", "three-sql", "3"],
            ["4", "four", "4"],
          ],
        );
        const [nextAuto] = await pg.begin(async (c) => {
          await c`set local role ws_sql_writer`;
          return c`insert into public.s1_orders (id, label, memo) values (5, 'five', 'm5') returning seq_id::text as seq_id`;
        });
        assert.equal(nextAuto.seq_id, "5");
        assert.equal(await historyCount(), histBefore + 1);
      }

      // =====================================================================
      // S2: Issue PR — gen_random_uuid() + UI update + UI delete + concurrent non-key edit preserved
      // =====================================================================
      {
        const histBefore = await historyCount();
        const issueId = await createIssue(
          "S2 uuid + update/delete + concurrent memo",
        );
        const dev = makeDevice(issueId);
        const addUuid = await invoke(a, "table.alter", {
          rdb,
          branch: issueId,
          local_changes: await dev.local(),
          schema: "public",
          table: "s2_tokens",
          addColumn: {
            name: "token",
            type: "uuid",
            nullable: false,
            unique: true,
            defaultValue: "gen_random_uuid()",
          },
        });
        const confirmed = Object.fromEntries(
          addUuid.changes[0].after.backfill.rows.map((r) => [
            r.rowKey.oldValues[0].text,
            r.value.text,
          ]),
        );
        assert.match(confirmed["1"], UUID_RE);
        assert.match(confirmed["2"], UUID_RE);
        assert.match(confirmed["3"], UUID_RE);
        await dev.record(addUuid.changes);

        await uiUpdateRow(issueId, dev, "s2_tokens", 1, { label: "alpha-ui" });
        await uiDeleteRow(issueId, dev, "s2_tokens", 2);

        // Concurrent non-conflicting edit to memo on id=1 in Original
        await pg.begin(async (c) => {
          await c`set local role ws_sql_writer`;
          await c`update public.s2_tokens set memo = 'm1-concurrent' where id = 1`;
        });

        const uploaded = await dev.upload("S2 uuid PR");
        const pullId = uploaded.pullRequestId;
        const bRows = await invoke(b, "table.rows", {
          rdb,
          branch: issueId,
          local_changes: [],
          schema: "public",
          table: "s2_tokens",
          sort: { column: "id", direction: "asc" },
        });
        assert.deepEqual(
          bRows.rows.map((r) => [
            r.values.id,
            r.values.label,
            r.values.memo,
            r.values.token,
            r.branch_status,
          ]),
          [
            ["1", "alpha-ui", "m1-concurrent", confirmed["1"], "modified"],
            ["2", "beta", "m2", confirmed["2"], "deleted"],
            ["3", "gamma", "m3", confirmed["3"], null],
          ],
        );
        await approve(pullId, 1);
        const check = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pullId,
        });
        assert.equal(check.mergeBlock, null);
        assert.equal(check.databases[0].targets[0].conflictCount, 0);
        const merged = await invoke(b, "pullRequest.merge", {
          pullRequestId: pullId,
          expectedDataVersion: 1,
        });
        assert.equal(merged.state, "merged");

        const origRows = await pg`
          select id::text as id, label, memo, token::text as token
          from public.s2_tokens order by id`;
        assert.deepEqual(
          origRows.map((r) => [r.id, r.label, r.memo, r.token]),
          [
            ["1", "alpha-ui", "m1-concurrent", confirmed["1"]],
            ["3", "gamma", "m3", confirmed["3"]],
          ],
        );
        assert.equal(await historyCount(), histBefore + 1);
      }

      // =====================================================================
      // S3: Original Apply (require_review: false) — dual generated cols + UI update + UI delete + concurrent edit + idempotent retry
      // =====================================================================
      {
        await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
        const histBefore = await historyCount();
        const dev = makeDevice("original");
        const addSeq = await invoke(a, "table.alter", {
          rdb,
          branch: "original",
          local_changes: await dev.local(),
          schema: "public",
          table: "s3_orig",
          addColumn: {
            name: "seq_id",
            type: "bigint",
            nullable: false,
            defaultValue: "generated by default as identity",
          },
        });
        await dev.record(addSeq.changes);
        const addTok = await invoke(a, "table.alter", {
          rdb,
          branch: "original",
          local_changes: await dev.local(),
          schema: "public",
          table: "s3_orig",
          addColumn: {
            name: "token",
            type: "uuid",
            nullable: false,
            defaultValue: "gen_random_uuid()",
          },
        });
        const tokConfirmed = Object.fromEntries(
          addTok.changes[0].after.backfill.rows.map((r) => [
            r.rowKey.oldValues[0].text,
            r.value.text,
          ]),
        );
        await dev.record(addTok.changes);
        await uiUpdateRow("original", dev, "s3_orig", 1, {
          label: "orig-1-ui",
        });
        await uiDeleteRow("original", dev, "s3_orig", 2);

        // Concurrent non-conflicting edit on memo of id=1
        await pg.begin(async (c) => {
          await c`set local role ws_sql_writer`;
          await c`update public.s3_orig set memo = 'm1-orig-concurrent' where id = 1`;
        });

        const reqId = postId();
        const applied = await dev.apply(reqId);
        assert.equal(applied.state, "applied");
        const retry = await dev.apply(reqId, true);
        assert.equal(retry.state, "applied");
        assert.equal(retry.history.id, applied.history.id);

        const origRows = await pg`
          select id::text as id, label, memo, seq_id::text as seq_id, token::text as token
          from public.s3_orig order by id`;
        assert.deepEqual(
          origRows.map((r) => [r.id, r.label, r.memo, r.seq_id, r.token]),
          [
            ["1", "orig-1-ui", "m1-orig-concurrent", "1", tokConfirmed["1"]],
            ["3", "orig-3", "m3", "3", tokConfirmed["3"]],
          ],
        );
        const [nextAuto] = await pg.begin(async (c) => {
          await c`set local role ws_sql_writer`;
          return c`insert into public.s3_orig (id, label, memo) values (4, 'orig-4', 'm4') returning seq_id::text as seq_id, token::text as token`;
        });
        assert.equal(nextAuto.seq_id, "4");
        assert.match(nextAuto.token, UUID_RE);
        assert.equal(await historyCount(), histBefore + 1);
        await invoke(a, "rdb.update", { rdbId: rdb, require_review: true });
      }

      // =====================================================================
      // S4a: Real conflict — delete & re-insert same key/values (PR update) -> 0 partial apply
      // =====================================================================
      {
        const histBefore = await historyCount();
        const issueId = await createIssue("S4a delete+reinsert PR update");
        const dev = makeDevice(issueId);
        const addSeq = await invoke(a, "table.alter", {
          rdb,
          branch: issueId,
          local_changes: await dev.local(),
          schema: "public",
          table: "s4_reinsert_upd",
          addColumn: {
            name: "seq_id",
            type: "bigint",
            nullable: false,
            defaultValue: "generated by default as identity",
          },
        });
        await dev.record(addSeq.changes);
        await uiUpdateRow(issueId, dev, "s4_reinsert_upd", 1, {
          label: "one-edited",
        });
        const uploaded = await dev.upload("S4a PR");
        const pullId = uploaded.pullRequestId;
        await approve(pullId, 1);

        // Delete & re-insert identical key & value
        await pg.begin(async (c) => {
          await c`set local role ws_sql_writer`;
          await c`delete from public.s4_reinsert_upd where id = 1`;
          await c`insert into public.s4_reinsert_upd values (1, 'one')`;
        });

        const check = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pullId,
        });
        assert.equal(check.mergeBlock?.code, "conflicts");
        assert.ok(check.databases[0].targets[0].conflictCount >= 1);
        const diff = await invoke(b, "dataDiff.get", {
          pullRequestId: pullId,
          rdb,
          schema: "public",
          table: "s4_reinsert_upd",
          includeColumnAdds: true,
          includeConflicts: true,
        });
        assert.ok(
          diff.conflicts?.some((c) => c.kind === "identity_unverified"),
          `expected identity_unverified, got ${JSON.stringify(diff.conflicts)}`,
        );
        await assert.rejects(
          () =>
            invoke(b, "pullRequest.merge", {
              pullRequestId: pullId,
              expectedDataVersion: 1,
            }),
          (e) => e.code === "not_mergeable" && e.status === 409,
        );
        assert.deepEqual(
          (await columnsOf("s4_reinsert_upd")).map((c) => c.name),
          ["id", "label"],
        );
        assert.equal(await historyCount(), histBefore);
      }

      // =====================================================================
      // S4b: Real conflict — delete & re-insert same key/values (PR delete) -> 0 partial apply
      // =====================================================================
      {
        const histBefore = await historyCount();
        const issueId = await createIssue("S4b delete+reinsert PR delete");
        const dev = makeDevice(issueId);
        const addUuid = await invoke(a, "table.alter", {
          rdb,
          branch: issueId,
          local_changes: await dev.local(),
          schema: "public",
          table: "s4_reinsert_del",
          addColumn: {
            name: "token",
            type: "uuid",
            nullable: false,
            defaultValue: "gen_random_uuid()",
          },
        });
        await dev.record(addUuid.changes);
        await uiDeleteRow(issueId, dev, "s4_reinsert_del", 2);
        const uploaded = await dev.upload("S4b PR");
        const pullId = uploaded.pullRequestId;
        await approve(pullId, 1);

        await pg.begin(async (c) => {
          await c`set local role ws_sql_writer`;
          await c`delete from public.s4_reinsert_del where id = 2`;
          await c`insert into public.s4_reinsert_del values (2, 'two')`;
        });

        const check = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pullId,
        });
        assert.equal(check.mergeBlock?.code, "conflicts");
        await assert.rejects(
          () =>
            invoke(b, "pullRequest.merge", {
              pullRequestId: pullId,
              expectedDataVersion: 1,
            }),
          (e) => e.code === "not_mergeable" && e.status === 409,
        );
        assert.deepEqual(
          (await columnsOf("s4_reinsert_del")).map((c) => c.name),
          ["id", "label"],
        );
        assert.equal(await historyCount(), histBefore);
      }

      // =====================================================================
      // S4c: Real conflict — same-cell concurrent edit (PR update) -> update_update, 0 partial apply
      // =====================================================================
      {
        const histBefore = await historyCount();
        const issueId = await createIssue("S4c same-cell update conflict");
        const dev = makeDevice(issueId);
        const addSeq = await invoke(a, "table.alter", {
          rdb,
          branch: issueId,
          local_changes: await dev.local(),
          schema: "public",
          table: "s4_cell_upd",
          addColumn: {
            name: "seq_id",
            type: "bigint",
            nullable: false,
            defaultValue: "generated by default as identity",
          },
        });
        await dev.record(addSeq.changes);
        await uiUpdateRow(issueId, dev, "s4_cell_upd", 1, {
          label: "one-mine",
        });
        const uploaded = await dev.upload("S4c PR");
        const pullId = uploaded.pullRequestId;
        await approve(pullId, 1);

        await pg.begin(async (c) => {
          await c`set local role ws_sql_writer`;
          await c`update public.s4_cell_upd set label = 'one-other' where id = 1`;
        });

        const check = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pullId,
        });
        assert.equal(check.mergeBlock?.code, "conflicts");
        const diff = await invoke(b, "dataDiff.get", {
          pullRequestId: pullId,
          rdb,
          schema: "public",
          table: "s4_cell_upd",
          includeColumnAdds: true,
          includeConflicts: true,
        });
        const updConflict = diff.conflicts?.find(
          (c) => c.kind === "update_update",
        );
        assert.ok(
          updConflict,
          `expected update_update, got ${JSON.stringify(diff.conflicts)}`,
        );
        assert.ok(updConflict.choices.includes("keep_pull_request"));
        await assert.rejects(
          () =>
            invoke(b, "pullRequest.merge", {
              pullRequestId: pullId,
              expectedDataVersion: 1,
            }),
          (e) => e.code === "not_mergeable" && e.status === 409,
        );
        assert.deepEqual(
          (await columnsOf("s4_cell_upd")).map((c) => c.name),
          ["id", "label"],
        );
        assert.equal(await historyCount(), histBefore);
      }

      // =====================================================================
      // S4d: Real conflict — concurrent edit on row being deleted (PR delete) -> delete_update, 0 partial apply
      // =====================================================================
      {
        const histBefore = await historyCount();
        const issueId = await createIssue("S4d delete_update conflict");
        const dev = makeDevice(issueId);
        const addUuid = await invoke(a, "table.alter", {
          rdb,
          branch: issueId,
          local_changes: await dev.local(),
          schema: "public",
          table: "s4_cell_del",
          addColumn: {
            name: "token",
            type: "uuid",
            nullable: false,
            defaultValue: "gen_random_uuid()",
          },
        });
        await dev.record(addUuid.changes);
        await uiDeleteRow(issueId, dev, "s4_cell_del", 2);
        const uploaded = await dev.upload("S4d PR");
        const pullId = uploaded.pullRequestId;
        await approve(pullId, 1);

        await pg.begin(async (c) => {
          await c`set local role ws_sql_writer`;
          await c`update public.s4_cell_del set label = 'two-other' where id = 2`;
        });

        const check = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pullId,
        });
        assert.equal(check.mergeBlock?.code, "conflicts");
        const diff = await invoke(b, "dataDiff.get", {
          pullRequestId: pullId,
          rdb,
          schema: "public",
          table: "s4_cell_del",
          includeColumnAdds: true,
          includeConflicts: true,
        });
        assert.ok(
          diff.conflicts?.some((c) => c.kind === "delete_update"),
          `expected delete_update, got ${JSON.stringify(diff.conflicts)}`,
        );
        await assert.rejects(
          () =>
            invoke(b, "pullRequest.merge", {
              pullRequestId: pullId,
              expectedDataVersion: 1,
            }),
          (e) => e.code === "not_mergeable" && e.status === 409,
        );
        assert.deepEqual(
          (await columnsOf("s4_cell_del")).map((c) => c.name),
          ["id", "label"],
        );
        assert.equal(await historyCount(), histBefore);
      }

      // =====================================================================
      // S4e: Original Apply — same-cell conflict classification & 0 partial apply
      // =====================================================================
      {
        await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
        const histBefore = await historyCount();
        const dev = makeDevice("original");
        const addSeq = await invoke(a, "table.alter", {
          rdb,
          branch: "original",
          local_changes: await dev.local(),
          schema: "public",
          table: "s4_orig_conflict",
          addColumn: {
            name: "seq_id",
            type: "bigint",
            nullable: false,
            defaultValue: "generated by default as identity",
          },
        });
        await dev.record(addSeq.changes);
        await uiUpdateRow("original", dev, "s4_orig_conflict", 1, {
          label: "one-mine",
        });
        const localChanges = await dev.local();

        await pg.begin(async (c) => {
          await c`set local role ws_sql_writer`;
          await c`update public.s4_orig_conflict set label = 'one-other' where id = 1`;
        });

        const reqId = postId();
        const res = await dev.apply(reqId);
        assert.equal(res.state, "conflicts");
        const conflictId = res.conflicts[0].id;
        const detail = await invoke(a, "data.getApplyConflict", {
          rdb,
          requestId: reqId,
          changeId: conflictId,
          dataChanges: localChanges,
          includeKeyConflict: true,
        });
        assert.equal(detail.kind, "update_update");
        assert.equal(detail.columns[0].name, "label");
        assert.equal(detail.columns[0].current.text, "one-other");
        assert.deepEqual(
          (await columnsOf("s4_orig_conflict")).map((c) => c.name),
          ["id", "label"],
        );
        assert.equal(await historyCount(), histBefore);
        await invoke(a, "rdb.update", { rdbId: rdb, require_review: true });
      }

      // =====================================================================
      // S5a: Combined index.drop + generated col + FK + product FK + UI update/delete/insert + index.create
      // =====================================================================
      {
        const histBefore = await historyCount();
        const issueId = await createIssue("S5a full combo PR");
        const dev = makeDevice(issueId);

        const dropIdx = await invoke(a, "index.drop", {
          rdb,
          branch: issueId,
          local_changes: await dev.local(),
          schema: "public",
          table: "s5_combo",
          index: "s5_combo_label_idx",
        });
        await dev.record(dropIdx.changes);

        const addSeq = await invoke(a, "table.alter", {
          rdb,
          branch: issueId,
          local_changes: await dev.local(),
          schema: "public",
          table: "s5_combo",
          addColumn: {
            name: "seq_id",
            type: "bigint",
            nullable: false,
            defaultValue: "generated by default as identity",
          },
        });
        await dev.record(addSeq.changes);

        const addCust = await invoke(a, "table.alter", {
          rdb,
          branch: issueId,
          local_changes: await dev.local(),
          schema: "public",
          table: "s5_combo",
          addColumn: {
            name: "customer_id",
            type: "bigint",
            nullable: true,
            defaultValue: "",
            references: {
              schema: "public",
              table: "customers",
              column: "id",
              onDelete: "RESTRICT",
            },
          },
        });
        await dev.record(addCust.changes);

        const addOwner = await invoke(a, "table.alter", {
          rdb,
          branch: issueId,
          local_changes: await dev.local(),
          schema: "public",
          table: "s5_combo",
          addColumn: {
            name: "owner_id",
            type: "text",
            nullable: true,
            defaultValue: "",
            references: {
              schema: "work_system",
              table: "members",
              column: "id",
              onDelete: "SET NULL",
            },
          },
        });
        await dev.record(addOwner.changes);

        // Invalid FK must be rejected even with generated column present
        await assert.rejects(
          () =>
            uiUpdateRow(issueId, dev, "s5_combo", 1, {
              customer_id: "99999",
            }),
          (e) => e.status === 400 || e.status === 409,
        );
        await assert.rejects(
          async () =>
            invoke(a, "row.insert", {
              rdb,
              branch: issueId,
              local_changes: await dev.local(),
              schema: "public",
              table: "s5_combo",
              values: {
                id: "99",
                label: "bad-fk",
                owner_id: "00000000-0000-0000-0000-000000000000",
              },
            }),
          (e) => e.status === 400 || e.status === 409,
        );

        // Valid edits
        await uiUpdateRow(issueId, dev, "s5_combo", 1, {
          label: "one-combo",
          customer_id: "7",
          owner_id: a.id,
        });
        await uiDeleteRow(issueId, dev, "s5_combo", 2);
        const ins = await invoke(a, "row.insert", {
          rdb,
          branch: issueId,
          local_changes: await dev.local(),
          schema: "public",
          table: "s5_combo",
          values: {
            id: "4",
            label: "four-combo",
            customer_id: "8",
            owner_id: b.id,
          },
        });
        assert.equal(ins.changes[0].after.seq_id.text, "4");
        await dev.record(ins.changes);

        const createIdx = await invoke(a, "index.create", {
          rdb,
          branch: issueId,
          local_changes: await dev.local(),
          schema: "public",
          table: "s5_combo",
          index: "s5_combo_label_idx",
          columns: ["seq_id", "label"],
        });
        await dev.record(createIdx.changes);

        const uploaded = await dev.upload("S5a combo PR");
        const pullId = uploaded.pullRequestId;
        await approve(pullId, 1);
        const check = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pullId,
        });
        assert.equal(check.mergeBlock, null);
        assert.equal(check.databases[0].targets[0].conflictCount, 0);
        const merged = await invoke(b, "pullRequest.merge", {
          pullRequestId: pullId,
          expectedDataVersion: 1,
        });
        assert.equal(merged.state, "merged");

        const origRows = await pg`
          select id::text as id, label, seq_id::text as seq_id, customer_id::text as customer_id, owner_id::text as owner_id
          from public.s5_combo order by id`;
        assert.deepEqual(
          origRows.map((r) => [
            r.id,
            r.label,
            r.seq_id,
            r.customer_id,
            r.owner_id,
          ]),
          [
            ["1", "one-combo", "1", "7", a.id],
            ["3", "three", "3", null, null],
            ["4", "four-combo", "4", "8", b.id],
          ],
        );
        assert.deepEqual(await indexesOf("s5_combo"), [
          { name: "s5_combo_label_idx", cols: ["seq_id", "label"] },
        ]);
        assert.equal(await historyCount(), histBefore + 1);
      }

      // =====================================================================
      // S5b: FK parent deleted before merge -> 0 partial apply (index + generated col rolled back)
      // =====================================================================
      {
        const histBefore = await historyCount();
        await pg.begin(async (c) => {
          await c`set local role ws_sql_writer`;
          await c`insert into public.customers values (77, 'TempCust')`;
        });
        const issueId = await createIssue("S5b FK parent deleted rollback");
        const dev = makeDevice(issueId);
        const dropIdx = await invoke(a, "index.drop", {
          rdb,
          branch: issueId,
          local_changes: await dev.local(),
          schema: "public",
          table: "s5_fk_fail",
          index: "s5_fk_fail_label_idx",
        });
        await dev.record(dropIdx.changes);
        const addSeq = await invoke(a, "table.alter", {
          rdb,
          branch: issueId,
          local_changes: await dev.local(),
          schema: "public",
          table: "s5_fk_fail",
          addColumn: {
            name: "seq_id",
            type: "bigint",
            nullable: false,
            defaultValue: "generated by default as identity",
          },
        });
        await dev.record(addSeq.changes);
        const addCust = await invoke(a, "table.alter", {
          rdb,
          branch: issueId,
          local_changes: await dev.local(),
          schema: "public",
          table: "s5_fk_fail",
          addColumn: {
            name: "customer_id",
            type: "bigint",
            nullable: true,
            defaultValue: "",
            references: {
              schema: "public",
              table: "customers",
              column: "id",
              onDelete: "RESTRICT",
            },
          },
        });
        await dev.record(addCust.changes);
        await uiUpdateRow(issueId, dev, "s5_fk_fail", 1, {
          customer_id: "77",
        });

        const uploaded = await dev.upload("S5b FK rollback PR");
        const pullId = uploaded.pullRequestId;
        await approve(pullId, 1);

        // Delete parent row 77
        await pg.begin(async (c) => {
          await c`set local role ws_sql_writer`;
          await c`delete from public.customers where id = 77`;
        });

        const check = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pullId,
        });
        assert.equal(check.mergeBlock?.code, "conflicts");
        const diff = await invoke(b, "dataDiff.get", {
          pullRequestId: pullId,
          rdb,
          schema: "public",
          table: "s5_fk_fail",
          includeColumnAdds: true,
          includeTableIndexes: true,
          includeConflicts: true,
        });
        assert.ok(
          diff.conflicts?.some((c) => c.kind === "constraint"),
          `expected constraint conflict, got ${JSON.stringify(diff.conflicts)}`,
        );
        await assert.rejects(
          () =>
            invoke(b, "pullRequest.merge", {
              pullRequestId: pullId,
              expectedDataVersion: 1,
            }),
          (e) => e.code === "not_mergeable" && e.status === 409,
        );
        // Zero partial apply: index intact, columns unchanged, history unchanged
        assert.deepEqual(await indexesOf("s5_fk_fail"), [
          { name: "s5_fk_fail_label_idx", cols: ["label"] },
        ]);
        assert.deepEqual(
          (await columnsOf("s5_fk_fail")).map((c) => c.name),
          ["id", "label"],
        );
        assert.equal(await historyCount(), histBefore);
      }

      // =====================================================================
      // S5c: Timeline interleaving — prior insert + prior delete -> addColumn(identity) -> post-add update + post-add delete
      // =====================================================================
      {
        const issueId = await createIssue("S5c timeline interleaving");
        const dev = makeDevice(issueId);
        const ins = await invoke(a, "row.insert", {
          rdb,
          branch: issueId,
          local_changes: await dev.local(),
          schema: "public",
          table: "s5_timeline",
          values: { id: "4", label: "four" },
        });
        await dev.record(ins.changes);
        await uiDeleteRow(issueId, dev, "s5_timeline", 2);

        // Surviving rows at this moment: id=1 -> 1, id=3 -> 2, id=4 -> 3
        const addSeq = await invoke(a, "table.alter", {
          rdb,
          branch: issueId,
          local_changes: await dev.local(),
          schema: "public",
          table: "s5_timeline",
          addColumn: {
            name: "seq_id",
            type: "bigint",
            nullable: false,
            defaultValue: "generated by default as identity",
          },
        });
        assert.deepEqual(
          addSeq.changes[0].after.backfill.rows.map((r) => [
            r.rowKey.oldValues[0].text,
            r.value.text,
          ]),
          [
            ["1", "1"],
            ["3", "2"],
            ["4", "3"],
          ],
        );
        await dev.record(addSeq.changes);

        // Post-add edits: update id=1 and delete id=3 (id=4 must keep seq_id='3'!)
        await uiUpdateRow(issueId, dev, "s5_timeline", 1, {
          label: "one-after",
        });
        await uiDeleteRow(issueId, dev, "s5_timeline", 3);

        const uploaded = await dev.upload("S5c timeline PR");
        const pullId = uploaded.pullRequestId;
        await approve(pullId, 1);
        const check = await invoke(b, "pullRequest.checkData", {
          pullRequestId: pullId,
        });
        assert.equal(check.mergeBlock, null);
        assert.equal(check.databases[0].targets[0].conflictCount, 0);
        const merged = await invoke(b, "pullRequest.merge", {
          pullRequestId: pullId,
          expectedDataVersion: 1,
        });
        assert.equal(merged.state, "merged");

        const origRows = await pg`
          select id::text as id, label, seq_id::text as seq_id
          from public.s5_timeline order by id`;
        assert.deepEqual(
          origRows.map((r) => [r.id, r.label, r.seq_id]),
          [
            ["1", "one-after", "1"],
            ["4", "four", "3"],
          ],
        );
        const [nextAuto] = await pg.begin(async (c) => {
          await c`set local role ws_sql_writer`;
          return c`insert into public.s5_timeline (id, label) values (5, 'five') returning seq_id::text as seq_id`;
        });
        assert.equal(nextAuto.seq_id, "4");
      }

      // =====================================================================
      // S6: Legacy format (no after.backfill) & keyless table compatibility
      // =====================================================================
      {
        // Legacy without backfill on non-empty table: preview 400, PR conflict, merge 409
        const issueLegacy = await createIssue("S6 legacy non-empty");
        const devL = makeDevice(issueLegacy);
        const validAdd = await invoke(a, "table.alter", {
          rdb,
          branch: issueLegacy,
          local_changes: [],
          schema: "public",
          table: "s6_legacy_nonempty",
          addColumn: {
            name: "seq_id",
            type: "bigint",
            nullable: false,
            defaultValue: "generated by default as identity",
          },
        });
        const { backfill: _strip, ...legacyAfter } = validAdd.changes[0].after;
        await devL.record([{ ...validAdd.changes[0], after: legacyAfter }]);
        await assert.rejects(
          () =>
            invoke(a, "table.rows", {
              rdb,
              branch: issueLegacy,
              local_changes: [],
              schema: "public",
              table: "s6_legacy_nonempty",
            }).then(async () =>
              invoke(a, "table.rows", {
                rdb,
                branch: issueLegacy,
                local_changes: await devL.local(),
                schema: "public",
                table: "s6_legacy_nonempty",
              }),
            ),
          (e) => e.code === "invalid_input" && e.status === 400,
        );
        const upL = await devL.upload("S6 legacy non-empty PR");
        const prL = upL.pullRequestId;
        await approve(prL, 1);
        const checkL = await invoke(b, "pullRequest.checkData", {
          pullRequestId: prL,
        });
        assert.equal(checkL.mergeBlock?.code, "conflicts");
        await assert.rejects(
          () =>
            invoke(b, "pullRequest.merge", {
              pullRequestId: prL,
              expectedDataVersion: 1,
            }),
          (e) => e.code === "not_mergeable" && e.status === 409,
        );

        // Legacy without backfill on empty table -> succeeds
        const issueEmpty = await createIssue("S6 legacy empty");
        const devE = makeDevice(issueEmpty);
        const addEmpty = await invoke(a, "table.alter", {
          rdb,
          branch: issueEmpty,
          local_changes: [],
          schema: "public",
          table: "s6_legacy_empty",
          addColumn: {
            name: "seq_id",
            type: "bigint",
            nullable: false,
            defaultValue: "generated by default as identity",
          },
        });
        const { backfill: _strip2, ...emptyAfter } = addEmpty.changes[0].after;
        await devE.record([{ ...addEmpty.changes[0], after: emptyAfter }]);
        const upE = await devE.upload("S6 legacy empty PR");
        await approve(upE.pullRequestId, 1);
        const mergedE = await invoke(b, "pullRequest.merge", {
          pullRequestId: upE.pullRequestId,
          expectedDataVersion: 1,
        });
        assert.equal(mergedE.state, "merged");

        // Keyless empty table + identity primary key -> succeeds
        const issueKeylessEmpty = await createIssue("S6 keyless empty");
        const devKE = makeDevice(issueKeylessEmpty);
        const addPk = await invoke(a, "table.alter", {
          rdb,
          branch: issueKeylessEmpty,
          local_changes: [],
          schema: "public",
          table: "s6_keyless_empty",
          addColumn: {
            name: "id",
            type: "bigint",
            nullable: false,
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
        });
        assert.deepEqual(addPk.changes[0].after.backfill, { rows: [] });
        await devKE.record(addPk.changes);
        const upKE = await devKE.upload("S6 keyless empty PK");
        await approve(upKE.pullRequestId, 1);
        const mergedKE = await invoke(b, "pullRequest.merge", {
          pullRequestId: upKE.pullRequestId,
          expectedDataVersion: 1,
        });
        assert.equal(mergedKE.state, "merged");

        // Keyless non-empty table + generated default -> 400 invalid_input
        const issueKeylessRows = await createIssue("S6 keyless rows");
        await assert.rejects(
          () =>
            invoke(a, "table.alter", {
              rdb,
              branch: issueKeylessRows,
              local_changes: [],
              schema: "public",
              table: "s6_keyless_rows",
              addColumn: {
                name: "seq_id",
                type: "bigint",
                nullable: false,
                defaultValue: "generated by default as identity",
              },
            }),
          (e) => e.code === "invalid_input" && e.status === 400,
        );
      }

      // =====================================================================
      // S7: DV-09 10,000 / 10,001 row boundary & dual generated columns shared-row deduplication
      // =====================================================================
      {
        await pg.begin(async (c) => {
          await c`set local role ws_sql_writer`;
          await c.unsafe(`
            create table public.dv09_exact_10k (id integer primary key, label text not null);
            insert into public.dv09_exact_10k (id, label)
              select g, 'r-' || g from generate_series(1, 10000) g;
            create table public.dv09_over_10k (id integer primary key, label text not null);
            insert into public.dv09_over_10k (id, label)
              select g, 'r-' || g from generate_series(1, 10001) g;
            create table public.dv09_one (id integer primary key, label text not null);
            insert into public.dv09_one (id, label) values (1, 'extra');
          `);
        });
        await track("public", "dv09_exact_10k");
        await track("public", "dv09_over_10k");
        await track("public", "dv09_one");

        const issueDv = await createIssue("S7 DV-09 10,000/10,001 boundary");
        const devDv = makeDevice(issueDv);

        // 10,001-row table: table.alter rejected with too_many_changes (both identity & uuid)
        await assert.rejects(
          () =>
            invoke(a, "table.alter", {
              rdb,
              branch: issueDv,
              local_changes: [],
              schema: "public",
              table: "dv09_over_10k",
              addColumn: {
                name: "seq_id",
                type: "bigint",
                nullable: false,
                defaultValue: "generated by default as identity",
              },
            }),
          (e) => e.code === "too_many_changes",
        );
        await assert.rejects(
          () =>
            invoke(a, "table.alter", {
              rdb,
              branch: issueDv,
              local_changes: [],
              schema: "public",
              table: "dv09_over_10k",
              addColumn: {
                name: "token",
                type: "uuid",
                nullable: false,
                defaultValue: "gen_random_uuid()",
              },
            }),
          (e) => e.code === "too_many_changes",
        );

        // 10,000-row table: 1st generated column (identity) succeeds
        const add10kId = await invoke(a, "table.alter", {
          rdb,
          branch: issueDv,
          local_changes: await devDv.local(),
          schema: "public",
          table: "dv09_exact_10k",
          addColumn: {
            name: "seq_id",
            type: "bigint",
            nullable: false,
            defaultValue: "generated by default as identity",
          },
        });
        assert.equal(add10kId.changes[0].after.backfill.rows.length, 10000);
        await devDv.record(add10kId.changes);

        const move1 = await invoke(a, "dataBranch.checkMove", {
          rdb,
          branch: issueDv,
          expectedWorkspaceId: rdb,
          expectedMemberId: a.id,
          local_changes: await devDv.local(),
          otherRdbRows: 0,
        });
        assert.equal(move1.rowCount, 10000);

        // 2nd generated column (uuid) sharing the EXACT SAME 10,000 rows -> deduplicated to 10,000!
        const add10kUuid = await invoke(a, "table.alter", {
          rdb,
          branch: issueDv,
          local_changes: await devDv.local(),
          schema: "public",
          table: "dv09_exact_10k",
          addColumn: {
            name: "token",
            type: "uuid",
            nullable: false,
            defaultValue: "gen_random_uuid()",
          },
        });
        assert.equal(add10kUuid.changes[0].after.backfill.rows.length, 10000);
        await devDv.record(add10kUuid.changes);

        const move2 = await invoke(a, "dataBranch.checkMove", {
          rdb,
          branch: issueDv,
          expectedWorkspaceId: rdb,
          expectedMemberId: a.id,
          local_changes: await devDv.local(),
          otherRdbRows: 0,
        });
        assert.equal(move2.rowCount, 10000);

        // Editing an existing row among those 10,000 rows stays deduplicated at 10,000
        const upd1 = await invoke(a, "data.execute", {
          rdb,
          branch: issueDv,
          query_id: postId(),
          local_changes: await devDv.local(),
          sql: "update public.dv09_exact_10k set label = 'r-1-edited' where id = 1",
        });
        await devDv.record(upd1.changes);
        const move3 = await invoke(a, "dataBranch.checkMove", {
          rdb,
          branch: issueDv,
          expectedWorkspaceId: rdb,
          expectedMemberId: a.id,
          local_changes: await devDv.local(),
          otherRdbRows: 0,
        });
        assert.equal(move3.rowCount, 10000);

        // Adding 1 more distinct row (10,001st) via row.insert, another table's generated column, or otherRdbRows -> too_many_changes!
        await assert.rejects(
          async () =>
            invoke(a, "row.insert", {
              rdb,
              branch: issueDv,
              local_changes: await devDv.local(),
              schema: "public",
              table: "dv09_exact_10k",
              values: { id: "10001", label: "over-limit" },
            }),
          (e) => e.code === "too_many_changes",
        );
        await assert.rejects(
          async () =>
            invoke(a, "table.alter", {
              rdb,
              branch: issueDv,
              local_changes: await devDv.local(),
              schema: "public",
              table: "dv09_one",
              addColumn: {
                name: "seq_id",
                type: "bigint",
                nullable: false,
                defaultValue: "generated by default as identity",
              },
            }),
          (e) => e.code === "too_many_changes",
        );
        await assert.rejects(
          async () =>
            invoke(a, "dataBranch.checkMove", {
              rdb,
              branch: issueDv,
              expectedWorkspaceId: rdb,
              expectedMemberId: a.id,
              local_changes: await devDv.local(),
              otherRdbRows: 1,
            }),
          (e) => e.code === "too_many_changes",
        );
      }
    },
  );
});
