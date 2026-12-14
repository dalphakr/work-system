import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { postId } from "../../local/src/post-id.ts";
import { Runtime } from "../../local/src/runtime.ts";
import { openExternalRdbFixture } from "./external-rdb.fixture.mjs";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

test("external Issue INSERT survives a device restart without writing the Warehouse", async (t) => {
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
      const deviceDir = await mkdtemp(join(tmpdir(), "external-issue-device-"));
      const priorServer = process.env.WORK_SYSTEM_DATA_DIR;
      const priorDevice = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
      process.env.WORK_SYSTEM_DATA_DIR = databaseDir;
      process.env.WORK_SYSTEM_LOCAL_DATA_DIR = deviceDir;
      let device = new Runtime();
      try {
        const { rdbId: rdb } = await invoke(a, "rdb.connect", {
          name: "warehouse",
          display_name: "Warehouse",
          connection: writer,
          visibility: "public",
          included_schemas: ["sales"],
        });
        const target = { rdb, schema: "sales", table: "orders" };
        const input = {
          ...target,
          branch,
          local_changes: [],
          values: { id: "004", label: "proposed" },
        };
        await assert.rejects(invoke(b, "row.insert", input), {
          code: "forbidden",
        });
        assert.equal(
          (await invoke(b, "rdb.join", { rdbId: rdb })).my_role,
          "member",
        );
        const {
          changes: [change],
        } = await invoke(b, "row.insert", input);
        assert.equal(change.rdbId, rdb);
        assert.equal(
          change.relationOid,
          Number(
            (await warehouse`select 'sales.orders'::regclass::oid oid`)[0].oid,
          ),
        );
        assert.deepEqual(change.rowKey, {
          kind: "primary",
          columns: [{ name: "id", type: "int4" }],
          newValues: [{ type: "int4", text: "4" }],
        });
        assert.deepEqual(change.after, {
          id: { type: "int4", text: "4" },
          label: { type: "text", text: "proposed" },
        });
        const login = {
          type: "bind",
          accountId: b.id,
          workspaceId: workspace,
          serverOrigin: transport.origin,
          sessionCookie: b.state.headers.get("cookie"),
        };
        await device.parent(login);
        const scope = {
          rdb,
          branch,
          expectedWorkspaceId: workspace,
          expectedMemberId: b.id,
        };
        const snapshot = () => device.command("local.data.getChanges", scope);
        await device.command("local.data.record", {
          ...scope,
          requestId: postId(),
          baseHash: (await snapshot()).hash,
          changes: [change],
        });
        const saved = await snapshot();
        assert.equal(saved.changes.length, 1);
        assert.equal(saved.changes[0].rdbId, rdb);
        assert.equal(saved.changes[0].recordedBy, b.id);
        assert.deepEqual(saved.changes[0].rowKey, change.rowKey);
        device.close();
        device = new Runtime();
        await device.parent(login);
        assert.deepEqual(await snapshot(), saved);
        await assert.rejects(
          invoke(b, "row.insert", { ...input, local_changes: saved.changes }),
          { code: "conflict" },
        );
        await assert.rejects(
          invoke(b, "row.insert", { ...input, values: { id: "1" } }),
          { code: "conflict" },
        );
        assert.deepEqual(
          (await invoke(a, "table.rows", target)).rows.map((r) => r.values.id),
          ["1", "2", "3"],
        );
        await warehouse`revoke insert on sales.orders from qa_writer`;
        await assert.rejects(invoke(b, "row.insert", input), {
          code: "read_only",
        });
        await warehouse`grant insert on sales.orders to qa_writer`;
        await invoke(a, "rdb.update", { rdbId: rdb, included_schemas: [] });
        await assert.rejects(invoke(b, "row.insert", input), {
          code: "not_found",
        });
        await invoke(a, "rdb.update", {
          rdbId: rdb,
          included_schemas: ["sales"],
        });
        assert.deepEqual(await snapshot(), saved);
        // 08 DE-13 5-1: a user trigger keeps the definition from being reproduced.
        await warehouse`create function sales.keep() returns trigger language plpgsql as 'begin return new; end'`;
        await warehouse`create trigger keep before insert on sales.orders for each row execute function sales.keep()`;
        await assert.rejects(invoke(b, "row.insert", input), {
          code: "invalid_input",
        });
        assert.equal(
          (await invoke(b, "table.describe", target)).row_editing,
          "unsupported",
        );
        await invoke(b, "rdb.leave", { rdbId: rdb });
        await assert.rejects(invoke(b, "row.insert", input), {
          code: "forbidden",
        });
        assert.equal(
          (await warehouse`select count(*)::int n from sales.orders`)[0].n,
          3,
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
