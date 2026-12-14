import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { postId } from "../../apps/local/src/post-id.ts";
import { Runtime } from "../../apps/local/src/runtime.ts";
import { openExternalRdbFixture } from "../../apps/server/test/external-rdb.fixture.mjs";
import { openStoppableExternalRdbFixture } from "../../apps/server/test/external-rdb-outage.fixture.mjs";
import { exerciseRowPreview } from "../../apps/server/test/row-preview.fixture.mjs";
import { prepareOriginalRowTracking } from "../../packages/db/src/original-row-edits.ts";
import { channelMembers } from "../../packages/db/src/schema/conversations.ts";
import {
  projectMembers,
  repositoryGrants,
} from "../../packages/db/src/schema/projects.ts";
import { createReviewedCustomers } from "./reviewed-customers.fixture.mjs";

export function withMultiRdbDevicePull(t, exercise, { stoppable = true } = {}) {
  return exerciseRowPreview(
    t,
    undefined,
    async (ctx) => {
      const {
        a,
        b,
        branch,
        channelId,
        db,
        databaseDir,
        host,
        invoke,
        projectId,
        rdb: workspace,
        transport,
      } = ctx;
      const warehouse = stoppable
        ? await openStoppableExternalRdbFixture()
        : await openExternalRdbFixture({ host, dir: databaseDir });
      const dir = await mkdtemp(join(tmpdir(), "multi-rdb-device-"));
      const env = {
        WORK_SYSTEM_DATA_DIR: databaseDir,
        WORK_SYSTEM_LOCAL_DATA_DIR: dir,
      };
      const previous = Object.keys(env).map((key) => [key, process.env[key]]);
      Object.assign(process.env, env);
      let runtime = new Runtime();
      const login = {
        type: "bind",
        accountId: a.id,
        workspaceId: workspace,
        serverOrigin: transport.origin,
        sessionCookie: a.state.headers.get("cookie"),
      };
      const command = (name, input) => runtime.command(name, input);
      const restart = async () => {
        await runtime.shutdown();
        runtime = new Runtime();
        await runtime.parent(login);
      };
      const identity = {
        expectedWorkspaceId: workspace,
        expectedMemberId: a.id,
      };
      try {
        for (const member of [a, b]) {
          await db.insert(projectMembers).values({
            projectId,
            userId: member.id,
            role: "member",
          });
          await db.insert(repositoryGrants).values({
            projectId,
            memberId: member.id,
            state: "granted",
            login: member === a ? "author" : "reviewer",
          });
          await db
            .insert(channelMembers)
            .values({ channelId, userId: member.id });
        }
        await runtime.parent(login);
        const { tables } = await invoke(a, "table.list", {
          rdb: workspace,
          schema: "public",
        });
        const { oid: relationOid } = tables.find(
          (table) => table.name === "people",
        );
        await db.transaction((tx) =>
          prepareOriginalRowTracking(
            tx,
            { workspaceId: workspace, rdbId: workspace, memberId: a.id },
            { schema: "public", table: "people", relationOid },
          ),
        );
        const scope = { ...identity, rdb: workspace, branch };
        const customers = await createReviewedCustomers({
          ...ctx,
          base: { rdb: workspace, branch },
          scope,
          snapshot: () => command("local.data.getChanges", scope),
          command,
        });
        const { rdbId: external } = await invoke(a, "rdb.connect", {
          name: "warehouse",
          display_name: "Warehouse",
          connection: warehouse.writer,
          visibility: "public",
          included_schemas: ["sales"],
        });
        await invoke(b, "rdb.join", { rdbId: external });
        const orders = { rdb: external, schema: "sales", table: "orders" };
        async function stageIssue({
          title = "Review customers and orders",
          orderId = "4",
          stageOrder = true,
          privateIssue = false,
        } = {}) {
          const { threadId: issueId } = await invoke(
            a,
            "projects.issue.create",
            {
              channelId,
              ...(privateIssue && { visibility: "private" }),
              title,
              body: "One data pull request for two databases.",
            },
          );
          const scopeFor = (rdb) => ({ ...identity, rdb, branch: issueId });
          const snapshot = (rdb) =>
            command("local.data.getChanges", scopeFor(rdb));
          async function record(rdb, baseHash, changes) {
            return command("local.data.record", {
              ...scopeFor(rdb),
              requestId: postId(),
              baseHash,
              changes,
            });
          }
          async function updateCustomer(status) {
            const view = await snapshot(workspace);
            const row = {
              ...customers.addr,
              branch: issueId,
              relationOid: customers.relationOid,
              local_changes: view.changes,
              row_key: {
                kind: "primary",
                columns: [{ name: "id", type: "int8" }],
                oldValues: [{ type: "int8", text: "2" }],
              },
            };
            const { conflicts, ...observed } = await invoke(
              a,
              "row.beginEdit",
              row,
            );
            assert.ok(observed.originalRowId);
            const { changes } = await invoke(a, "row.update", {
              ...row,
              ...observed,
              values: { status },
            });
            await record(workspace, view.hash, changes);
            return snapshot(workspace);
          }
          await updateCustomer("reviewed update");
          if (stageOrder) {
            const oldOrders = await snapshot(external);
            const { changes } = await invoke(a, "row.insert", {
              ...orders,
              branch: issueId,
              local_changes: oldOrders.changes,
              values: { id: orderId, label: "reviewed order" },
            });
            await record(external, oldOrders.hash, changes);
          }
          async function plan(rdbs = [workspace, external]) {
            const selections = await Promise.all(
              rdbs.map(async (rdb) => {
                const { hash, changes } = await snapshot(rdb);
                return {
                  rdb,
                  baseHash: hash,
                  targetIds: [...new Set(changes.map((c) => c.targetId))],
                };
              }),
            );
            return {
              ...identity,
              branch: issueId,
              destination: "create_pull_request",
              body: title,
              draft: false,
              selections,
            };
          }
          const submit = (input) => command("local.data.upload", input);
          async function publish() {
            const {
              requestId: pullId,
              dataVersion,
              accepted,
            } = await submit(await plan());
            return { pullId, dataVersion, accepted };
          }
          async function watchAcknowledgedUpload(input, receipt) {
            assert.deepEqual((await snapshot(workspace)).changes, []);
            assert.deepEqual((await snapshot(external)).changes, []);
            const later = await updateCustomer("local after acknowledgement");
            let uploads = 0;
            for (const name of [
              "pullRequest.createData",
              "pullRequest.addDataChanges",
            ]) {
              transport.beforeNextCommand(name, () => {
                uploads++;
              });
            }
            return async () => {
              await restart();
              assert.deepEqual(await submit(input), receipt);
              assert.equal(uploads, 0);
              assert.deepEqual(await snapshot(workspace), later);
              assert.deepEqual((await snapshot(external)).changes, []);
            };
          }
          const approve = ({ pullId, dataVersion }) =>
            invoke(b, "thread.create", {
              id: postId(),
              parentThreadId: pullId,
              body: "Reviewed the current data version.",
              review: { verdict: "approve", data_version: dataVersion },
            });
          return {
            issueId,
            scopeFor,
            snapshot,
            updateCustomer,
            plan,
            submit,
            publish,
            watchAcknowledgedUpload,
            approve,
          };
        }
        await exercise({
          ...ctx,
          workspace,
          external,
          warehouse,
          orders,
          customers,
          command,
          device: () => runtime,
          restart,
          stageIssue,
        });
      } finally {
        try {
          await runtime.shutdown();
        } finally {
          for (const [key, value] of previous)
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
          await warehouse.close();
          await rm(dir, { recursive: true, force: true });
        }
      }
    },
    true,
  );
}
