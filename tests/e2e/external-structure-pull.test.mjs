import assert from "node:assert/strict";
import test from "node:test";
import { postId } from "../../apps/local/src/post-id.ts";
import { withMultiRdbDevicePull } from "./multi-rdb-device-pull.fixture.mjs";

test("08 DX-05 an external Issue's structure changes show in the PR Diff and merge in one transaction", async (t) =>
  withMultiRdbDevicePull(
    t,
    async ({ a, b, db, invoke, command, stageIssue, external, warehouse }) => {
      const issue = await stageIssue({
        title: "Add an order status",
        stageOrder: false,
      });
      const orders = {
        rdb: external,
        schema: "sales",
        table: "orders",
        branch: issue.issueId,
      };
      async function record(calculate) {
        const view = await issue.snapshot(external);
        const { changes } = await calculate(view.changes);
        await command("local.data.record", {
          ...issue.scopeFor(external),
          requestId: postId(),
          baseHash: view.hash,
          changes,
        });
      }
      await record((local_changes) =>
        invoke(a, "table.alter", {
          ...orders,
          local_changes,
          addColumn: {
            name: "status",
            type: "text",
            defaultValue: "'open'",
            nullable: false,
          },
        }),
      );
      await record((local_changes) =>
        invoke(a, "index.create", {
          ...orders,
          local_changes,
          index: "orders_status_idx",
          columns: ["status"],
        }),
      );
      await record((local_changes) =>
        invoke(a, "table.create", {
          rdb: external,
          branch: issue.issueId,
          local_changes,
          schema: "sales",
          table: "refunds",
          columns: [
            { name: "id", type: "int", primaryKey: true, nullable: false },
          ],
        }),
      );
      const columns = async () =>
        (
          await warehouse.warehouse`select column_name from information_schema.columns
            where table_schema='sales' and table_name='orders' order by ordinal_position`
        ).map((r) => r.column_name);
      assert.deepEqual(await columns(), ["id", "label"]);

      // The Issue branch shows its added column over the original rows.
      const branchRows = await invoke(a, "table.rows", {
        ...orders,
        local_changes: (await issue.snapshot(external)).changes,
        limit: 50,
      });
      assert.deepEqual(
        branchRows.rows.map((r) => r.values),
        [
          { id: "1", label: "first", status: "open" },
          { id: "2", label: null, status: "open" },
          { id: "3", label: "last", status: "open" },
        ],
      );
      const branchChanges = (await issue.snapshot(external)).changes;
      const refunds = branchChanges.find((c) => c.tableName === "refunds");
      const createdRows = await invoke(a, "table.rows", {
        rdb: external,
        schema: "sales",
        table: "refunds",
        branch: issue.issueId,
        local_changes: branchChanges,
        createdTable: {
          id: refunds.id,
          version: refunds.version,
          targetId: refunds.targetId,
        },
        limit: 50,
      });
      assert.deepEqual(createdRows.rows, []);

      const upload = await issue.submit(await issue.plan([external]));
      const { requestId: pullId, dataVersion } = upload;
      const diff = await invoke(b, "dataDiff.get", {
        pullRequestId: pullId,
        rdb: external,
        schema: "sales",
        table: "orders",
        cursor: 0,
        includeColumnAdds: true,
        includeTableIndexes: true,
      });
      assert.deepEqual(
        diff.changes.map((c) =>
          c.after.column ? c.after.column.name : c.after.index.name,
        ),
        ["status", "orders_status_idx"],
      );
      await issue.approve({ pullId, dataVersion });
      const pg = db.$client;
      const history = () =>
        pg`select id::text from work_system_internal.data_pull_history where pull_id=${pullId}`;

      // A changed original leaves the whole merge unapplied (DR-15).
      await warehouse.warehouse`alter table sales.orders add column note text`;
      const merge = () =>
        invoke(b, "pullRequest.merge", {
          pullRequestId: pullId,
          expectedDataVersion: dataVersion,
        });
      await assert.rejects(merge(), { code: "not_mergeable" });
      assert.deepEqual(await columns(), ["id", "label", "note"]);
      assert.equal((await history()).length, 0);
      await warehouse.warehouse`alter table sales.orders drop column note`;

      const merged = await merge();
      assert.deepEqual(await columns(), ["id", "label", "status"]);
      assert.equal(
        (
          await warehouse.warehouse`select count(*)::int n from pg_class where relname in ('orders_status_idx','refunds')`
        )[0].n,
        2,
      );
      assert.deepEqual(await merge(), merged);
      assert.equal((await history()).length, 1);
      const items = (
        await invoke(b, "dataHistory.list", {
          rdb: external,
          schema: "sales",
          table: "orders",
        })
      ).items;
      assert.equal(items.length, 1);
    },
    { stoppable: false },
  ));

test("08 DH-03 an external column deletion reverts on an Issue with its kept values", async (t) =>
  withMultiRdbDevicePull(
    t,
    async ({ a, b, invoke, command, stageIssue, external, warehouse }) => {
      const orders = { rdb: external, schema: "sales", table: "orders" };
      async function publish(title, calculate) {
        const issue = await stageIssue({ title, stageOrder: false });
        const view = await issue.snapshot(external);
        const { changes } = await calculate(issue.issueId, view.changes);
        await command("local.data.record", {
          ...issue.scopeFor(external),
          requestId: postId(),
          baseHash: view.hash,
          changes,
        });
        const upload = await issue.submit(await issue.plan([external]));
        await issue.approve({
          pullId: upload.requestId,
          dataVersion: upload.dataVersion,
        });
        await invoke(b, "pullRequest.merge", {
          pullRequestId: upload.requestId,
          expectedDataVersion: upload.dataVersion,
        });
        return changes;
      }
      const rows = () =>
        warehouse.warehouse`select to_jsonb(o) as row from sales.orders o order by id`.then(
          (r) => r.map((x) => x.row),
        );
      const before = await rows();
      await publish("Delete the order label", (branch, local_changes) =>
        invoke(a, "table.alter", {
          ...orders,
          branch,
          local_changes,
          dropColumn: "label",
        }),
      );
      assert.deepEqual(
        (await rows()).map((r) => Object.keys(r)),
        before.map(() => ["id"]),
      );
      const [entry] = (await invoke(b, "dataHistory.list", orders)).items;
      const restored = await publish(
        "Restore the order label",
        async (branch, local_changes) => {
          const plan = await invoke(a, "dataHistory.revert", {
            id: entry.id,
            branch,
            local_changes,
            includeColumnDrops: true,
          });
          assert.deepEqual(plan.conflicts, []);
          return plan;
        },
      );
      assert.equal(restored[0].after.column.name, "label");
      assert.deepEqual(await rows(), before);
    },
    { stoppable: false },
  ));

test("08 DE-14 Original Apply commits external structure and Metric View changes together", async (t) =>
  withMultiRdbDevicePull(
    t,
    async ({ a, b, invoke, command, workspace, external, warehouse }) => {
      await invoke(a, "rdb.update", { rdbId: external, require_review: false });
      const scope = {
        expectedWorkspaceId: workspace,
        expectedMemberId: a.id,
        rdb: external,
        branch: "original",
      };
      async function record(calculate) {
        const view = await command("local.data.getChanges", scope);
        const { changes } = await calculate(view.changes);
        await command("local.data.record", {
          ...scope,
          requestId: postId(),
          baseHash: view.hash,
          changes,
        });
      }
      await record((local_changes) =>
        invoke(a, "table.alter", {
          rdb: external,
          schema: "sales",
          table: "orders",
          branch: "original",
          local_changes,
          addColumn: { name: "status", type: "text", nullable: true },
        }),
      );
      await record((local_changes) =>
        invoke(a, "metricView.save", {
          rdb: external,
          branch: "original",
          local_changes,
          name: "order_counts",
          yaml: "base: sales.orders\nmetrics:\n  order_count:\n    sql: count(*)\n",
        }),
      );
      const recorded = await command("local.data.getChanges", scope);
      assert.deepEqual(
        recorded.changes.map((c) => c.op),
        ["structure", "metric_view"],
      );
      const applied = await command("local.data.apply", {
        ...scope,
        requestId: postId(),
        baseHash: recorded.hash,
        targetIds: recorded.changes.map((c) => c.targetId),
      });
      assert.equal(applied.state, "applied");
      assert.deepEqual(
        applied.history.changes.map((c) => c.op),
        ["structure", "metric_view"],
      );
      assert.equal(
        (
          await warehouse.warehouse`select count(*)::int n from information_schema.columns
            where table_schema='sales' and table_name='orders' and column_name='status'`
        )[0].n,
        1,
      );
      const saved = await invoke(b, "metricView.get", {
        rdb: external,
        branch: "original",
        local_changes: [],
        name: "order_counts",
      });
      assert.match(saved.yaml, /order_count/);
    },
    { stoppable: false },
  ));

test("08 DE-07 an external narrowing keeps values, names a broken index, and reverts", async (t) =>
  withMultiRdbDevicePull(
    t,
    async ({ a, b, invoke, command, stageIssue, external, warehouse }) => {
      const pg = warehouse.warehouse;
      await pg`insert into sales.orders(id,label) values (4,'fixed')`;
      await pg`create unique index orders_label_uq on sales.orders(label)`;
      const orders = { rdb: external, schema: "sales", table: "orders" };
      async function publish(title, calculate) {
        const issue = await stageIssue({ title, stageOrder: false });
        const view = await issue.snapshot(external);
        const { changes } = await calculate(issue.issueId, view.changes);
        await command("local.data.record", {
          ...issue.scopeFor(external),
          requestId: postId(),
          baseHash: view.hash,
          changes,
        });
        const upload = await issue.submit(await issue.plan([external]));
        await issue.approve({
          pullId: upload.requestId,
          dataVersion: upload.dataVersion,
        });
        await invoke(b, "pullRequest.merge", {
          pullRequestId: upload.requestId,
          expectedDataVersion: upload.dataVersion,
        });
        return issue;
      }
      const narrow = (branch, local_changes, type) =>
        invoke(a, "table.alter", {
          ...orders,
          branch,
          local_changes,
          column: "label",
          alterColumn: { type },
          retainValues: true,
        });
      const state = async () => ({
        type: (
          await pg`select format_type(atttypid,atttypmod) as t from pg_attribute
            where attrelid='sales.orders'::regclass and attname='label'`
        )[0].t,
        labels: (await pg`select label from sales.orders order by id`).map(
          (r) => r.label,
        ),
      });
      const original = await state();
      const probe = await stageIssue({ title: "Probe", stageOrder: false });
      await assert.rejects(narrow(probe.issueId, [], "varchar(2)"), {
        code: "invalid_input",
        message: /orders_label_uq/,
      });
      await publish("Shorten the label", (branch, local_changes) =>
        narrow(branch, local_changes, "varchar(4)"),
      );
      assert.deepEqual(await state(), {
        type: "character varying(4)",
        labels: ["firs", null, "last", "fixe"],
      });
      const entry = (await invoke(b, "dataHistory.list", orders)).items[0];
      await publish("Restore the label", async (branch, local_changes) => {
        const plan = await invoke(a, "dataHistory.revert", {
          id: entry.id,
          branch,
          local_changes,
          includeRetainedTypeChanges: true,
        });
        assert.deepEqual(plan.conflicts, []);
        return plan;
      });
      assert.deepEqual(await state(), original);
    },
    { stoppable: false },
  ));

test("08 DE-07 external schemas are created, renamed and deleted with the shown schemas", async (t) =>
  withMultiRdbDevicePull(
    t,
    async ({
      a,
      b,
      invoke,
      command,
      stageIssue,
      workspace,
      external,
      warehouse,
    }) => {
      const pg = warehouse.warehouse;
      await pg`insert into sales.orders(id,label) values (4,'fixed')`;
      const shown = async () =>
        (await invoke(b, "rdb.get", { rdbId: external })).included_schemas;
      const namespaces = async () =>
        (
          await pg`select nspname::text as name from pg_namespace
            where nspname in ('archive','archive_old','staging') order by 1`
        ).map((r) => r.name);

      // An Issue creates a schema with a table; the merge shows it (DX-03).
      const issue = await stageIssue({ title: "Stage", stageOrder: false });
      async function recordOnIssue(calculate) {
        const view = await issue.snapshot(external);
        const { changes } = await calculate(view.changes);
        await command("local.data.record", {
          ...issue.scopeFor(external),
          requestId: postId(),
          baseHash: view.hash,
          changes,
        });
      }
      await recordOnIssue((local_changes) =>
        invoke(a, "schema.create", {
          rdb: external,
          branch: issue.issueId,
          local_changes,
          schema: "staging",
        }),
      );
      await recordOnIssue((local_changes) =>
        invoke(a, "table.create", {
          rdb: external,
          branch: issue.issueId,
          local_changes,
          schema: "staging",
          table: "items",
          columns: [
            { name: "id", type: "int", primaryKey: true, nullable: false },
          ],
        }),
      );
      const upload = await issue.submit(await issue.plan([external]));
      const summary = await invoke(b, "dataDiff.get", {
        pullRequestId: upload.requestId,
        rdb: external,
        schema: "staging",
        cursor: 0,
        includeSchemaCreates: true,
      });
      assert.deepEqual(
        summary.changes.map((c) => c.targetKind),
        ["schema"],
      );
      await issue.approve({
        pullId: upload.requestId,
        dataVersion: upload.dataVersion,
      });
      await invoke(b, "pullRequest.merge", {
        pullRequestId: upload.requestId,
        expectedDataVersion: upload.dataVersion,
      });
      assert.deepEqual(await namespaces(), ["staging"]);
      assert.deepEqual(await shown(), ["sales", "staging"]);
      assert.equal(
        (await pg`select to_regclass('staging.items') is not null as ok`)[0].ok,
        true,
      );

      // Original direct edits (DE-14) need the connection's privileges.
      await invoke(a, "rdb.update", { rdbId: external, require_review: false });
      const scope = {
        expectedWorkspaceId: workspace,
        expectedMemberId: a.id,
        rdb: external,
        branch: "original",
      };
      async function apply(calculate) {
        const view = await command("local.data.getChanges", scope);
        const { changes } = await calculate(view.changes);
        await command("local.data.record", {
          ...scope,
          requestId: postId(),
          baseHash: view.hash,
          changes,
        });
        const recorded = await command("local.data.getChanges", scope);
        const applied = await command("local.data.apply", {
          ...scope,
          requestId: postId(),
          baseHash: recorded.hash,
          targetIds: recorded.changes.map((c) => c.targetId),
        });
        assert.equal(applied.state, "applied");
        return applied;
      }
      const createArchive = (local_changes) =>
        invoke(a, "schema.create", {
          rdb: external,
          branch: "original",
          local_changes,
          schema: "archive",
        });
      await pg`revoke create on database warehouse from qa_writer`;
      await assert.rejects(createArchive([]), {
        code: "forbidden",
        message: "This database connection can't change the schema.",
      });
      await pg`grant create on database warehouse to qa_writer`;
      await apply(createArchive);
      await apply((local_changes) =>
        invoke(a, "table.create", {
          rdb: external,
          branch: "original",
          local_changes,
          schema: "archive",
          table: "notes",
          columns: [
            { name: "id", type: "int", primaryKey: true, nullable: false },
          ],
        }),
      );
      await pg`insert into archive.notes values (7)`;
      assert.deepEqual(await shown(), ["sales", "staging", "archive"]);
      await apply((local_changes) =>
        invoke(a, "schema.rename", {
          rdb: external,
          branch: "original",
          local_changes,
          schema: "archive",
          newName: "archive_old",
        }),
      );
      assert.deepEqual(await namespaces(), ["archive_old", "staging"]);
      assert.deepEqual(await shown(), ["sales", "staging", "archive_old"]);
      const dropped = await apply((local_changes) =>
        invoke(a, "schema.drop", {
          rdb: external,
          branch: "original",
          local_changes,
          schema: "archive_old",
        }),
      );
      assert.deepEqual(
        dropped.history.changes.map((c) => [c.targetKind, c.keptValues?.kind]),
        [
          ["table", "rows"],
          ["schema", undefined],
        ],
      );
      assert.deepEqual(await namespaces(), ["staging"]);
      assert.deepEqual(await shown(), ["sales", "staging"]);

      // A schema outside the shown ones stays out of reach.
      await pg`create schema hidden authorization qa_writer`;
      await assert.rejects(
        invoke(a, "schema.drop", {
          rdb: external,
          branch: "original",
          local_changes: [],
          schema: "hidden",
        }),
        { code: "not_found" },
      );
      // Every entry stays in History for the database's readers.
      const history = (await invoke(b, "dataHistory.list", { rdb: external }))
        .items;
      assert.equal(history.length, 5);
    },
    { stoppable: false },
  ));

test("08 DH-03 an external table deletion reverts with its definition and rows", async (t) =>
  withMultiRdbDevicePull(
    t,
    async ({
      a,
      b,
      invoke,
      db,
      command,
      stageIssue,
      workspace,
      external,
      warehouse,
    }) => {
      const pg = warehouse.warehouse;
      await pg`create table sales.refunds (
        id serial primary key,
        order_id int not null references sales.orders(id),
        amount numeric(8,2) not null check (amount > 0),
        doubled numeric generated always as (amount * 2) stored,
        note text,
        unique (order_id, note))`;
      await pg`create index refunds_note_idx on sales.refunds(note)`;
      await pg`comment on table sales.refunds is 'Money back'`;
      await pg`comment on column sales.refunds.note is 'Why'`;
      await pg`alter table sales.refunds owner to qa_writer`;
      await pg`insert into sales.refunds(order_id,amount,note) values (1,5.5,'late'),(3,2,null)`;
      const shape = async () =>
        (
          await pg`select
            (select json_agg(json_build_object('name',a.attname,'type',format_type(a.atttypid,a.atttypmod),
                'notNull',a.attnotnull,'default',pg_get_expr(d.adbin,d.adrelid),'generated',a.attgenerated) order by a.attnum)
              from pg_attribute a left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
              where a.attrelid='sales.refunds'::regclass and a.attnum>0 and not a.attisdropped) as columns,
            (select json_agg(conname || ' ' || pg_get_constraintdef(oid) order by conname)
              from pg_constraint where conrelid='sales.refunds'::regclass and contype<>'n') as constraints,
            (select json_agg(indexrelid::regclass::text order by indexrelid::regclass::text)
              from pg_index where indrelid='sales.refunds'::regclass) as indexes,
            obj_description('sales.refunds'::regclass,'pg_class') as description,
            col_description('sales.refunds'::regclass,5) as note,
            (select json_agg(to_jsonb(r) order by r.id) from sales.refunds r) as rows`
        )[0];
      // Sequence position can lead the largest surviving row.
      await pg`select nextval('sales.refunds_id_seq')`;
      const before = await shape();

      await invoke(a, "rdb.update", { rdbId: external, require_review: false });
      const scope = {
        expectedWorkspaceId: workspace,
        expectedMemberId: a.id,
        rdb: external,
        branch: "original",
      };
      async function apply(calculate) {
        const view = await command("local.data.getChanges", scope);
        const { changes } = await calculate(view.changes);
        await command("local.data.record", {
          ...scope,
          requestId: postId(),
          baseHash: view.hash,
          changes,
        });
        const recorded = await command("local.data.getChanges", scope);
        const applied = await command("local.data.apply", {
          ...scope,
          requestId: postId(),
          baseHash: recorded.hash,
          targetIds: recorded.changes.map((c) => c.targetId),
        });
        assert.equal(applied.state, "applied");
        return applied;
      }
      const dropped = await apply((local_changes) =>
        invoke(a, "table.drop", {
          rdb: external,
          schema: "sales",
          table: "refunds",
          branch: "original",
          local_changes,
          includeTableIndexes: true,
        }),
      );
      assert.equal(
        (
          await pg`select to_regclass('sales.refunds') is null and to_regclass('sales.refunds_id_seq') is null as gone`
        )[0].gone,
        true,
      );

      // A Revert's restore goes through an Issue like the built-in RDB's.
      const issue = await stageIssue({
        title: "Restore refunds",
        stageOrder: false,
      });
      const revert = (local_changes) =>
        invoke(a, "dataHistory.revert", {
          id: dropped.history.id,
          branch: issue.issueId,
          local_changes,
          includeTableDrops: true,
          includeTableIndexes: true,
        });
      const historyId = dropped.history.id;
      const history = () =>
        invoke(a, "dataHistory.get", { rdb: external, id: historyId });
      const current = await history();
      assert.deepEqual(current.changes[0].before.externalRestore, {
        ownerOid: (
          await pg`select oid::int8::float8 as oid from pg_roles where rolname='qa_writer'`
        )[0].oid,
        access: "owner-default",
        rowSecurity: false,
        userTriggers: 0,
        referencedSchemas: ["sales"],
        version: 1,
        owner: "qa_writer",
      });
      assert.equal(current.revertBlockedReason, undefined);
      const store = db.$client;
      await store`update work_system_internal.data_pull_history set changes=changes #- '{0,before,externalRestore}' where id=${historyId}`;
      const legacy = await history();
      assert.match(
        legacy.revertBlockedReason,
        /original table’s restore checks were not recorded/,
      );
      await assert.rejects(revert([]), {
        code: "conflict",
        message: legacy.revertBlockedReason,
      });
      await store`update work_system_internal.data_pull_history set changes=jsonb_set(changes,'{0,before,externalRestore}',${JSON.stringify(current.changes[0].before.externalRestore)}::text::jsonb) where id=${historyId}`;
      // Creating the table again needs CREATE on its schema (DE-07).
      await pg`revoke create on schema sales from qa_writer`;
      await assert.rejects(revert([]), {
        code: "forbidden",
        message: "This database connection can't change the table structure.",
      });
      await pg`grant create on schema sales to qa_writer`;
      const view = await issue.snapshot(external);
      const plan = await revert(view.changes);
      assert.deepEqual(plan.conflicts, []);
      await command("local.data.record", {
        ...issue.scopeFor(external),
        requestId: postId(),
        baseHash: view.hash,
        changes: plan.changes,
      });
      const upload = await issue.submit(await issue.plan([external]));
      await issue.approve({
        pullId: upload.requestId,
        dataVersion: upload.dataVersion,
      });
      await invoke(b, "pullRequest.merge", {
        pullRequestId: upload.requestId,
        expectedDataVersion: upload.dataVersion,
      });
      assert.deepEqual(await shape(), before);
      // The serial column continues after the restored rows.
      assert.equal(
        (
          await pg`insert into sales.refunds(order_id,amount) values (2,1) returning id`
        )[0].id,
        4,
      );
    },
    { stoppable: false },
  ));

test("external Table deletion refuses unarchived privileges, row security and triggers at calculation, Apply and merge", async (t) =>
  withMultiRdbDevicePull(
    t,
    async ({
      a,
      b,
      db,
      invoke,
      command,
      stageIssue,
      workspace,
      external,
      warehouse,
    }) => {
      const pg = warehouse.warehouse;
      await pg`create table sales.protected_sample(id integer primary key)`;
      await pg`alter table sales.protected_sample owner to qa_writer`;
      await pg`insert into sales.protected_sample values (1)`;
      await invoke(a, "rdb.update", { rdbId: external, require_review: false });
      const drop = (branch) =>
        invoke(a, "table.drop", {
          rdb: external,
          schema: "sales",
          table: "protected_sample",
          branch,
          local_changes: [],
          includeTableIndexes: true,
        });
      const unchanged = async () => {
        assert.deepEqual(
          (await pg`select id from sales.protected_sample`).map((r) => r.id),
          [1],
        );
        const [{ n }] =
          await db.$client`select count(*)::int as n from work_system_internal.data_pull_history where rdb_id=${external}`;
        assert.equal(n, 0);
      };

      const scope = {
        expectedWorkspaceId: workspace,
        expectedMemberId: a.id,
        rdb: external,
        branch: "original",
      };
      const issued = await stageIssue({
        title: "Check the original table before deletion",
        stageOrder: false,
      });
      for (const branch of ["original", issued.issueId]) {
        const target =
          branch === "original" ? scope : issued.scopeFor(external);
        const view = await command("local.data.getChanges", target);
        const { changes } = await drop(branch);
        await command("local.data.record", {
          ...target,
          requestId: postId(),
          baseHash: view.hash,
          changes,
        });
      }
      const pull = await issued.submit(await issued.plan([external]));
      await issued.approve({
        pullId: pull.requestId,
        dataVersion: pull.dataVersion,
      });
      await pg`grant select on sales.protected_sample to qa_reader`;
      await assert.rejects(drop("original"), /owner or access privileges/);
      const staged = await command("local.data.getChanges", scope);
      const apply = () =>
        command("local.data.apply", {
          ...scope,
          requestId: postId(),
          baseHash: staged.hash,
          targetIds: staged.changes.map((c) => c.targetId),
        });
      await assert.rejects(apply(), /owner or access privileges/);
      await unchanged();
      await assert.rejects(
        invoke(b, "pullRequest.merge", {
          pullRequestId: pull.requestId,
          expectedDataVersion: pull.dataVersion,
        }),
        /owner or access privileges/,
      );
      await unchanged();

      await pg`create schema private_fixture`;
      await pg`create table private_fixture.parent(id integer primary key)`;
      await pg`create table sales.dependent(id integer references private_fixture.parent)`;
      await pg`alter table sales.dependent owner to qa_writer`;
      await assert.rejects(
        invoke(a, "table.drop", {
          rdb: external,
          schema: "sales",
          table: "dependent",
          branch: "original",
          local_changes: [],
        }),
        /foreign key references/,
      );
      // Each feature alone is ineligible, including dormant policies and disabled triggers.
      await pg`create table sales.policy_sample(id integer primary key)`;
      await pg`alter table sales.policy_sample owner to qa_writer`;
      const preview = () =>
        invoke(a, "table.drop", {
          rdb: external,
          schema: "sales",
          table: "policy_sample",
          branch: "original",
          local_changes: [],
        });
      await pg`alter table sales.policy_sample enable row level security`;
      await assert.rejects(preview(), /row security policies/);
      await pg`alter table sales.policy_sample disable row level security`;
      await pg`create policy fixture_policy on sales.policy_sample using (true)`;
      await assert.rejects(preview(), /row security policies/);
      await pg`drop policy fixture_policy on sales.policy_sample`;
      await pg`create function sales.fixture_noop() returns trigger language plpgsql as 'begin return new; end'`;
      await pg`create trigger fixture_noop before insert on sales.policy_sample for each row execute function sales.fixture_noop()`;
      await pg`alter table sales.policy_sample disable trigger fixture_noop`;
      await assert.rejects(preview(), /trigger settings/);
      await unchanged();
    },
    { stoppable: false },
  ));
