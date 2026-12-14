import assert from "node:assert/strict";
import test from "node:test";
import { postId } from "../../apps/local/src/post-id.ts";
import { withMultiRdbDevicePull } from "./multi-rdb-device-pull.fixture.mjs";

// 08 EN-01·EN-04·EN-10: an external database defines Entities through the same
// Issue → data PR → approval → merge path as the built-in database.
test("EN-01 external Entity is reviewed, merged and linked on the Warehouse", async (t) =>
  withMultiRdbDevicePull(
    t,
    async ({ a, b, invoke, warehouse, external, stageIssue, command }) => {
      const pg = warehouse.warehouse;
      await pg`create table sales.customers(id int primary key, name text)`;
      await pg`create table sales.deals(id int primary key, customer_id int references sales.customers(id))`;
      await pg`create table sales.notes(id int primary key, customer_ref int)`;
      await pg`create table sales.labels(id int primary key, customer_ref text)`;
      await pg`insert into sales.customers values (7,'Acme'),(8,'Bolt')`;
      await pg`insert into sales.deals values (1,7),(2,8)`;
      await pg`insert into sales.notes values (1,7),(2,7),(3,8)`;
      for (const table of ["customers", "deals", "notes", "labels"])
        await pg.unsafe(`alter table sales.${table} owner to qa_writer`);
      await pg`create schema hidden authorization qa_writer`;
      await pg`create table hidden.people(id int primary key)`;
      await pg`alter table hidden.people owner to qa_writer`;
      const definition = {
        display_name: "Customer",
        description: "A warehouse customer",
        synonyms: [],
        key_schema: "sales",
        key_table: "customers",
        key_columns: ["id"],
        label_column: "name",
      };
      async function inIssue(title) {
        const issue = await stageIssue({ title, stageOrder: false });
        const scope = issue.scopeFor(external);
        const base = async () => ({
          rdb: external,
          branch: issue.issueId,
          local_changes: (await issue.snapshot(external)).changes,
        });
        const record = async ({ changes }) => {
          assert.equal(changes.length, 1);
          await command("local.data.record", {
            ...scope,
            requestId: postId(),
            baseHash: (await issue.snapshot(external)).hash,
            changes,
          });
        };
        const merge = async () => {
          const upload = await issue.submit(await issue.plan([external]));
          const pullRequestId = upload.requestId;
          const diff = await invoke(b, "dataDiff.get", {
            pullRequestId,
            rdb: external,
            schema: "sales",
            entity: "customer",
          });
          await issue.approve({
            pullId: pullRequestId,
            dataVersion: upload.dataVersion,
          });
          const merged = await invoke(b, "pullRequest.merge", {
            pullRequestId,
            expectedDataVersion: upload.dataVersion,
          });
          return { diff, merged };
        };
        return { issue, base, record, merge };
      }
      const list = async (who, extra = {}) =>
        (await invoke(who, "entity.list", { rdb: external, ...extra }))
          .entities;
      const fk = {
        kind: "foreign_key",
        schema_name: "sales",
        table_name: "deals",
        columns: ["customer_id"],
      };

      // A schema outside the connection's selected schemas is not visible.
      const first = await inIssue("Define the warehouse customer");
      await assert.rejects(
        invoke(a, "entity.save", {
          ...(await first.base()),
          name: "person",
          definition: {
            ...definition,
            key_schema: "hidden",
            key_table: "people",
            label_column: null,
          },
        }),
      );
      // Require review keeps the Warehouse original unchanged without a PR (DE-13).
      await assert.rejects(
        invoke(a, "entity.save", {
          rdb: external,
          branch: "original",
          local_changes: [],
          name: "customer",
          definition,
        }),
        { code: "review_required" },
      );
      const saved = await invoke(a, "entity.save", {
        ...(await first.base()),
        name: "customer",
        definition,
      });
      assert.equal(saved.changes[0].rdbId, external);
      await first.record(saved);
      // The Warehouse original has no Entity until another member approves the PR.
      assert.deepEqual(await list(b), []);
      const staged = await list(a, {
        branch: first.issue.issueId,
        local_changes: (await first.issue.snapshot(external)).changes,
      });
      assert.deepEqual(
        staged.map((e) => [e.name, e.links]),
        [["customer", [fk]]],
      );
      const { diff, merged } = await first.merge();
      assert.equal(diff.changes.length, 1);
      assert.match(diff.changes[0].after.yaml, /key_table: customers/);
      const [entity] = await list(b);
      assert.equal(entity.id, saved.changes[0].after.id);
      assert.equal(entity.rdb_id, external);
      assert.deepEqual(entity.links, [fk]);
      const history = await invoke(b, "dataHistory.get", {
        rdb: external,
        id: merged.applyId,
      });
      assert.deepEqual(history.changes, diff.changes);
      const detail = await invoke(b, "entity.get", {
        rdb: external,
        entity: "customer",
        key: ["7"],
      });
      assert.equal(detail.state, "ready");
      assert.equal(detail.row.values.name, "Acme");
      assert.deepEqual(
        detail.linked.map((t) => [
          t.table_name,
          t.rows.map((r) => r.values.id),
        ]),
        [["deals", ["1"]]],
      );

      // A manual link on a same-typed column without a foreign key (EN-04).
      const second = await inIssue("Link warehouse notes");
      const linkInput = async (overrides = {}) => ({
        ...(await second.base()),
        name: "customer",
        entityId: entity.id,
        schema_name: "sales",
        table_name: "notes",
        columns: ["customer_ref"],
        ...overrides,
      });
      await assert.rejects(
        invoke(a, "entity.link", await linkInput({ table_name: "labels" })),
        { code: "invalid_input" },
      );
      await second.record(await invoke(a, "entity.link", await linkInput()));
      await second.merge();
      const manual = {
        kind: "manual",
        schema_name: "sales",
        table_name: "notes",
        columns: ["customer_ref"],
      };
      assert.deepEqual((await list(b, { includeManualLinks: true }))[0].links, [
        fk,
        manual,
      ]);
      const linked = await invoke(b, "entity.get", {
        rdb: external,
        entity: "customer",
        key: ["7"],
        includeManualLinks: true,
      });
      assert.deepEqual(
        linked.linked.map((t) => [
          t.table_name,
          t.rows.map((r) => r.values.id).sort(),
        ]),
        [
          ["deals", ["1"]],
          ["notes", ["1", "2"]],
        ],
      );

      // Unlinking keeps the automatic foreign key (EN-10).
      const third = await inIssue("Unlink warehouse notes");
      await third.record(
        await invoke(a, "entity.unlink", {
          ...(await third.base()),
          name: "customer",
          entityId: entity.id,
          schema_name: "sales",
          table_name: "notes",
          columns: ["customer_ref"],
        }),
      );
      await third.merge();
      assert.deepEqual((await list(b, { includeManualLinks: true }))[0].links, [
        fk,
      ]);

      // A member who left cannot calculate Entity changes on the Warehouse.
      await invoke(b, "rdb.leave", { rdbId: external });
      await assert.rejects(
        invoke(b, "entity.save", {
          rdb: external,
          branch: third.issue.issueId,
          local_changes: [],
          name: "customer",
          definition,
        }),
        { code: "forbidden" },
      );
      assert.equal(
        (await pg`select count(*)::int n from sales.customers`)[0].n,
        2,
      );
    },
    { stoppable: false },
  ));
