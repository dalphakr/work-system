import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { getApplyReceipt } from "@work-system/protocol/data-apply";
import { dataUploadReceipt } from "@work-system/protocol/data-pulls";
import { tableCommands } from "@work-system/protocol/rdb-structure";
import { insertRow } from "@work-system/protocol/row-edits";
import { createSchema } from "@work-system/protocol/schema-create";
import { createTable } from "@work-system/protocol/table-create";
import { test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";

test.skip(
  !process.env.PAD_TEST_HOST,
  "Build the Swift tablet test host on macOS.",
);

function requestId() {
  const time = Date.now().toString(16).padStart(12, "0");
  return `${time.slice(0, 8)}-${time.slice(8)}-7${randomUUID().slice(15)}`;
}
type Snapshot = {
  hash: string;
  changes: {
    id: string;
    targetId: string;
    version: number;
    recordedBy: string;
    op: string;
  }[];
  pendingApplies?: { requestId: string; targetIds: string[] }[];
};

test("iPad edits survive web storage loss, recover a committed selection and respect revoked access", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page);
  try {
    const { database: rdb, peerId, threadId, owner } = scenario;
    const identity = { expectedWorkspaceId: rdb, expectedMemberId: peerId };
    const original = { ...identity, rdb, branch: "original" };
    const issue = { ...original, branch: threadId };
    const address = { rdb, schema: "sales", table: "tablet_orders" };
    const order = {
      ...address,
      filters: [{ column: "id", operator: "=", value: "999" }],
    };
    const asset = (
      await readdir(fileURLToPath(new URL("../dist/assets/", import.meta.url)))
    ).find((name) => /^dispatch-.*\.js$/.test(name));
    if (!asset) throw Error("Missing iPad command bundle.");
    // Use the application's actual dispatch export and the same authenticated
    // Swift loopback route used by the table editor. The owner is a separate client.
    async function run<T = unknown>(name: string, input: object): Promise<T> {
      return page.evaluate(
        async ({ name, input, asset }) => {
          if (name.startsWith("local.data.")) {
            const api = await import(`/assets/${asset}`);
            try {
              return await api.tabletCommand(name, input);
            } catch (e) {
              if (e instanceof Error && "code" in e)
                throw Error(`${name} ${e.code} ${e.message}`);
              throw e;
            }
          }
          const response = await fetch(`/api/commands/${name}`, {
            method: "POST",
            body: JSON.stringify(input),
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
          });
          const result = await response.json();
          if (!response.ok)
            throw Error(
              `${name} ${response.status} ${result.error?.code} ${result.error?.message}`,
            );
          return result;
        },
        { name, input, asset },
      );
    }
    const read = (scope = original) =>
      run<Snapshot>("local.data.getChanges", scope);
    const serverRow = async () =>
      tableCommands.rows.output.parse(await owner("table.rows", order)).rows;
    const clearWebState = async () => {
      await page.evaluate(() => {
        localStorage.clear();
        sessionStorage.clear();
      });
      const route = new URL(page.url()).pathname;
      const reload = await page.reload();
      console.log(
        `WebKit document reload ${route} returned HTTP ${reload?.status()}.`,
      );
      expect(reload?.status(), `Reloading ${route}`).toBe(200);
      await expect(
        page.getByRole("button", { name: "Account menu" }).first(),
      ).toBeVisible({ timeout: 25000 });
      expect(new URL(page.url()).pathname).toBe(route);
    };
    await owner("rdb.addMembers", { rdbId: rdb, memberIds: [peerId] });
    await connect(page, {
      origin: scenario.origin,
      email: scenario.peerEmail,
      password: scenario.peerPassword,
    });
    expect(await run("me.get", {})).toMatchObject({
      workspace: { id: rdb },
      member: { id: peerId },
    });
    const empty = await read();
    expect(empty.changes).toEqual([]);
    // The mobile seed creates orders with raw SQL, outside the production
    // row-tracking pass. Make an editable, keyed table via the product itself.
    const ddl = createTable.output.parse(
      await run(createTable.name, {
        ...address,
        branch: "original",
        local_changes: [],
        description: "Pickup orders",
        columns: [
          { name: "id", type: "integer", primaryKey: true, nullable: false },
          { name: "customer", type: "text", nullable: false },
          { name: "status", type: "text" },
          { name: "total", type: "numeric(10,2)" },
        ],
      }),
    );
    await run("local.data.record", {
      ...original,
      baseHash: empty.hash,
      requestId: requestId(),
      changes: ddl.changes,
    });
    const definition = await read();
    const table = definition.changes[0];
    if (!table) throw Error("Missing table change.");
    const createdTable = {
      id: table.id,
      version: table.version,
      targetId: table.targetId,
    };
    const proposal = insertRow.output.parse(
      await run(insertRow.name, {
        ...address,
        branch: "original",
        local_changes: definition.changes,
        createdTable,
        values: {
          id: "999",
          customer: "Tablet customer",
          total: "175.50",
          status: "Pending",
        },
      }),
    );
    const add = {
      ...original,
      requestId: requestId(),
      baseHash: definition.hash,
      changes: proposal.changes,
    };
    expect(await run("local.data.record", add)).toEqual({ changeCount: 2 });
    const recorded = await read();
    expect(recorded.changes).toMatchObject([
      { recordedBy: peerId, op: "structure", version: 1 },
      { recordedBy: peerId, op: "insert", version: 1 },
    ]);
    const catalog = tableCommands.list.output.parse(
      await owner("table.list", { rdb, schema: address.schema }),
    );
    expect(catalog.tables.some((t) => t.name === address.table)).toBe(false);
    expect(await readdir(join(host.work, "Changes"))).toHaveLength(1);
    await expect(
      run("local.data.getChanges", {
        ...original,
        expectedMemberId: scenario.memberId,
      }),
    ).rejects.toThrow(/forbidden|wrong_account/);
    // Race a first writer that read null before the table was recorded.
    // Reuse the current body so a host bug cannot replace the test selection.
    const stale = await page.evaluate(async (scope) => {
      const post = (body: object) =>
        fetch("/__ipad/journal", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      const { value } = await (await post(scope)).json();
      const response = await post({
        ...scope,
        expectedRevision: null,
        value: value.value,
      });
      return {
        status: response.status,
        code: (await response.json()).error?.code,
      };
    }, identity);
    expect(stale).toEqual({ status: 409, code: "conflict" });
    await clearWebState();
    expect(await read()).toEqual(recorded);
    expect(await run("local.data.record", add)).toEqual({ changeCount: 2 });
    await expect(
      run("local.data.record", { ...add, requestId: requestId() }),
    ).rejects.toThrow(/conflict/);
    const preview = tableCommands.rows.output.parse(
      await run("table.rows", {
        ...order,
        branch: "original",
        includeEditSource: true,
        createdTable,
        local_changes: recorded.changes,
      }),
    );
    expect(preview.rows).toMatchObject([
      {
        branch_status: "added",
        values: { customer: "Tablet customer", status: "Pending" },
      },
    ]);
    console.log(
      "Native reload preserved the member's calculated row. The owner still sees no order.",
    );

    const tableId = encodeURIComponent(
      JSON.stringify(["workspace", address.schema, address.table]),
    );
    await page.goto(`${host.origin}/#/database-table/${tableId}`);
    const row = page
      .locator('[data-slot="table-screen"] [data-slot="data-row"]')
      .filter({ hasText: "Tablet customer" });
    const status = row.locator('[data-column="status"]');
    await expect(status).toHaveText("Pending", { timeout: 12000 });
    await status.dblclick();
    const editor = status.getByRole("textbox");
    await expect(editor).toBeVisible({ timeout: 5000 });
    await editor.fill("Ready for pickup");
    await editor.press("Enter");
    await expect.poll(async () => (await read()).changes[1]?.version).toBe(2);
    await expect(status).toHaveText("Ready for pickup");
    const edited = await read();
    expect(edited.changes[1]?.id).toBe(recorded.changes[1]?.id);
    const other = createSchema.output.parse(
      await run(createSchema.name, {
        rdb,
        branch: "original",
        local_changes: edited.changes,
        schema: "campaign_review",
      }),
    );
    await run("local.data.record", {
      ...original,
      baseHash: edited.hash,
      changes: other.changes,
      requestId: requestId(),
    });
    const selected = await read();
    const [, insert, schema] = selected.changes;
    if (!insert || !schema)
      throw Error("Expected both the table and schema changes.");
    const apply = {
      ...original,
      baseHash: selected.hash,
      requestId: requestId(),
      targetIds: [insert.targetId],
    };
    // Interrupt the return path after the actual server has committed. No
    // fabricated response is used. The same request must recover on reload.
    let statusCode = 0;
    await page.route(
      "**/api/commands/data.apply",
      async (route) => {
        const result = await route.fetch();
        statusCode = result.status();
        await route.abort("failed");
      },
      { times: 1 },
    );
    await expect(run("local.data.apply", apply)).rejects.toThrow(
      /server_unreachable/,
    );
    expect(statusCode).toBe(200);
    expect(await serverRow()).toMatchObject([
      { values: { status: "Ready for pickup", total: "175.50" } },
    ]);
    expect(new URL(page.url()).pathname).toBe(
      `/data/workspace/schemas/${address.schema}/tables/${address.table}`,
    );
    await clearWebState();
    expect((await read()).pendingApplies).toEqual([
      { requestId: apply.requestId, targetIds: apply.targetIds },
    ]);
    const { receipt } = getApplyReceipt.output.parse(
      await run("local.data.getApplyReceipt", {
        ...original,
        requestId: apply.requestId,
      }),
    );
    expect(receipt).toMatchObject({
      state: "applied",
      requestId: apply.requestId,
      history: { actor: { id: peerId } },
      accepted: [
        { id: table.id, version: 1 },
        { id: insert.id, version: 2 },
      ],
    });
    const remaining = await read();
    expect(remaining.changes).toEqual([schema]);
    expect(remaining.pendingApplies).toEqual([]);
    console.log(
      "The real grid edit survived a dropped apply response. The receipt cleared only the selected table and edited row.",
    );

    await owner("rdb.removeMember", { rdbId: rdb, memberId: peerId });
    await expect(read()).rejects.toThrow(/forbidden/);
    expect(await run("local.data.listBranches", identity)).toEqual({
      branches: [],
    });
    await expect(
      run("local.data.apply", {
        ...original,
        requestId: requestId(),
        baseHash: remaining.hash,
        targetIds: [schema.targetId],
      }),
    ).rejects.toThrow(/forbidden/);
    await owner("rdb.addMembers", { rdbId: rdb, memberIds: [peerId] });
    expect(await read()).toEqual(remaining);
    console.log(
      "Revocation denied the pending schema read and apply. Rejoining recovered the same selection.",
    );

    const destination = await read(issue);
    await run("local.data.move", {
      ...original,
      baseHash: remaining.hash,
      requestId: requestId(),
      changes: [{ id: schema.id, version: schema.version }],
      destinationBranch: threadId,
      destinationHash: destination.hash,
    });
    const moved = await read(issue);
    expect(moved.changes).toEqual([schema]);
    const pullId = requestId();
    await run("local.data.createPrivatePull", {
      ...identity,
      id: pullId,
      issueId: threadId,
      branch: "",
      paths: [],
      body: "Review the campaign schema",
      data_targets: [schema.targetId],
      draft: true,
    });
    await expect(owner("thread.get", { threadId: pullId })).rejects.toThrow(
      /404/,
    );
    await clearWebState();
    expect(
      await run("local.data.privatePullOrigin", {
        ...identity,
        threadId: pullId,
        issueId: threadId,
      }),
    ).toEqual({ local: true });
    const publish = {
      ...identity,
      destination: "publish_private_pull_request",
      projectId: scenario.projectId,
      pullRequestId: pullId,
      branch: threadId,
      expectedPaths: [],
      scope: "thread_only",
      includeWorkLogs: false,
      draft: true,
      selections: [{ rdb, baseHash: moved.hash, targetIds: [schema.targetId] }],
    };
    const uploaded = dataUploadReceipt.parse(
      await run("local.data.upload", publish),
    );
    expect(uploaded.accepted).toEqual([
      { id: schema.id, version: schema.version },
    ]);
    expect(await run("local.data.upload", publish)).toEqual(uploaded);
    expect((await read(issue)).changes).toEqual([]);
    const proposed = { name: "campaign_review" };
    expect(
      (await owner("schema.list", { rdb, branch: threadId })).schemas,
    ).toContainEqual(expect.objectContaining(proposed));
    expect((await owner("schema.list", { rdb })).schemas).not.toContainEqual(
      expect.objectContaining(proposed),
    );
    console.log(
      "The private draft was author-only. Publication exposed the proposed schema on the Issue branch only.",
    );
  } finally {
    await host.close();
  }
});
