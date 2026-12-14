import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { postId } from "../../local/src/post-id.ts";
import { Runtime } from "../../local/src/runtime.ts";
import { openExternalRdbFixture } from "./external-rdb.fixture.mjs";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

// 08 DX-05, P-311: an external table is calculated with the built-in RDB's
// definition rules (DE-13 5-1) on a copy of every original row.
test("external Issue rows use the built-in definition rules and see every original row", async (t) => {
  await exerciseRowPreview(
    t,
    undefined,
    async ({
      host,
      databaseDir,
      invoke,
      a,
      b,
      rdb: workspace,
      branch,
      transport,
    }) => {
      const { writer, warehouse, close } = await openExternalRdbFixture({
        host,
        dir: databaseDir,
      });
      const deviceDir = await mkdtemp(join(tmpdir(), "external-rows-device-"));
      const priorServer = process.env.WORK_SYSTEM_DATA_DIR;
      const priorDevice = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
      process.env.WORK_SYSTEM_DATA_DIR = databaseDir;
      process.env.WORK_SYSTEM_LOCAL_DATA_DIR = deviceDir;
      const device = new Runtime();
      try {
        await warehouse`create type sales.stage as enum ('lead','won')`;
        await warehouse`create table sales.deals(
          id int generated always as identity primary key,
          code varchar(12) not null unique,
          amount numeric(10,2) not null default 0 check (amount >= 0),
          stage sales.stage not null default 'lead',
          closed_at timestamptz,
          note text)`;
        await warehouse`insert into sales.deals(code,amount,stage,closed_at)
          values ('A-1',10.5,'won','2026-12-01 10:00+09')`;
        await warehouse`alter type sales.stage owner to qa_writer`;
        await warehouse`alter table sales.deals owner to qa_writer`;
        await warehouse`grant select on sales.deals to qa_reader`;
        const { rdbId: rdb } = await invoke(a, "rdb.connect", {
          name: "warehouse",
          display_name: "Warehouse",
          connection: writer,
          visibility: "public",
          included_schemas: ["sales"],
        });
        await invoke(b, "rdb.join", { rdbId: rdb });
        const target = { rdb, schema: "sales", table: "deals" };
        assert.equal(
          (await invoke(b, "table.describe", target)).row_editing,
          "supported",
        );
        const input = { ...target, branch, local_changes: [] };
        const {
          changes: [change],
        } = await invoke(b, "row.insert", {
          ...input,
          values: { code: "B-2", amount: "7", stage: "won" },
        });
        assert.deepEqual(change.after, {
          id: { type: "int4", text: "2" },
          code: { type: "varchar", text: "B-2" },
          amount: { type: "numeric", text: "7.00" },
          stage: { type: "stage", text: "won" },
          closed_at: { type: "timestamptz", text: null },
          note: { type: "text", text: null },
        });
        assert.deepEqual(change.rowKey, {
          kind: "primary",
          columns: [{ name: "id", type: "int4" }],
          newValues: [{ type: "int4", text: "2" }],
        });
        const scope = {
          rdb,
          branch,
          expectedWorkspaceId: workspace,
          expectedMemberId: b.id,
        };
        await device.parent({
          type: "bind",
          accountId: b.id,
          workspaceId: workspace,
          serverOrigin: transport.origin,
          sessionCookie: b.state.headers.get("cookie"),
        });
        const snapshot = () => device.command("local.data.getChanges", scope);
        await device.command("local.data.record", {
          ...scope,
          requestId: postId(),
          baseHash: (await snapshot()).hash,
          changes: [change],
        });
        const saved = (await snapshot()).changes;
        const page = await invoke(b, "table.rows", {
          ...input,
          local_changes: saved,
          sort: { column: "id", direction: "asc" },
        });
        assert.deepEqual(
          page.rows.map((r) => [
            r.values.id,
            r.values.closed_at,
            r.branch_status,
          ]),
          [
            ["1", "2026-12-01 01:00:00+00", null],
            ["2", null, "added"],
          ],
        );
        // The copy holds the original rows, so their unique keys still apply.
        await assert.rejects(
          invoke(b, "row.insert", {
            ...input,
            local_changes: saved,
            values: { code: "A-1" },
          }),
          { code: "conflict" },
        );
        await assert.rejects(
          invoke(b, "row.insert", {
            ...input,
            values: { code: "C-3", amount: "-1" },
          }),
          { code: "invalid_input" },
        );
        await assert.rejects(
          invoke(b, "row.insert", {
            ...input,
            values: { code: "C-3", stage: "lost" },
          }),
          { code: "invalid_input" },
        );
        const next = await invoke(b, "row.insert", {
          ...input,
          local_changes: saved,
          values: { code: "C-3" },
        });
        assert.equal(next.changes[0].after.id.text, "3");
        assert.equal(next.changes[0].after.stage.text, "lead");
        assert.equal(
          (await warehouse`select count(*)::int n from sales.deals`)[0].n,
          1,
        );
      } finally {
        device.close();
        for (const [key, value] of [
          ["WORK_SYSTEM_DATA_DIR", priorServer],
          ["WORK_SYSTEM_LOCAL_DATA_DIR", priorDevice],
        ]) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        await close();
        await rm(deviceDir, { recursive: true, force: true });
      }
    },
    true,
  );
});
