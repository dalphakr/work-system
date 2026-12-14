import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { openExternalRdbFixture } from "../../server/test/external-rdb.fixture.mjs";
import { previewDarkTokens } from "./dark-preview";
import { openSession } from "./device-data-session";
import {
  addExternalIssueOrder,
  warehouseOrdersPath,
} from "./external-table-issue-insert";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("12.5 adds an external Issue row only on the author's device", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      host,
      databaseDir,
      branch,
      invoke,
      origin,
      author,
      reader,
    }) => {
      const warehouse = await openExternalRdbFixture({
        host,
        dir: databaseDir,
      });
      const authorContext = await browser.newContext();
      const readerContext = await browser.newContext();
      const previousDataDir = process.env.WORK_SYSTEM_DATA_DIR;
      process.env.WORK_SYSTEM_DATA_DIR = databaseDir;
      try {
        const { rdbId: rdb } = await invoke(b, "rdb.connect", {
          name: "warehouse",
          display_name: "Warehouse",
          connection: warehouse.writer,
          visibility: "private",
          included_schemas: ["sales"],
        });
        await invoke(b, "rdb.addMembers", { rdbId: rdb, memberIds: [a.id] });
        const table = { rdb, schema: "sales", table: "orders" };
        const A = await openSession(
          authorContext,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(
          readerContext,
          origin,
          b.state.headers,
          reader.discovery,
        );
        const inserts: unknown[] = [];
        const records: unknown[] = [];
        A.on("request", (request) => {
          if (request.url().endsWith("/api/commands/row.insert"))
            inserts.push(request.postDataJSON());
          if (request.url().endsWith("/api/commands/local.data.record"))
            records.push(request.postDataJSON());
        });
        await Promise.all([
          A.goto(origin + warehouseOrdersPath),
          B.goto(origin + warehouseOrdersPath),
        ]);
        const originalGrid = B.locator('[data-slot="data-grid"]').getByRole(
          "table",
        );
        await expect(originalGrid).toHaveAttribute("aria-rowcount", "3");
        await A.screenshot({ path: info.outputPath("original.png") });
        const add = A.getByRole("button", { name: "Insert row", exact: true });
        const dialog = A.getByRole("dialog", {
          name: "Insert row into orders",
        });
        await addExternalIssueOrder(
          A,
          { issueIdentifier: "FLOW-001", id: "4", label: "Device order" },
          async (input) => {
            for (const width of [1424, 710, 480]) {
              await A.setViewportSize({ width, height: 820 });
              await expect(input).toBeVisible();
              await A.screenshot({
                path: info.outputPath(`insert-${width}.png`),
              });
            }
            await previewDarkTokens(A, true);
            await expect(
              input.getByRole("button", { name: "Insert", exact: true }),
            ).toBeEnabled();
            await A.screenshot({
              path: info.outputPath("insert-480-dark.png"),
            });
            await previewDarkTokens(A, false);
          },
        );
        expect(inserts).toEqual([
          {
            ...table,
            branch,
            local_changes: [],
            values: { id: "4", label: "Device order" },
          },
        ]);
        expect(records).toHaveLength(1);
        const saved = await author.list(branch, rdb);
        expect(saved.changes).toHaveLength(1);
        const [recorded] = saved.changes;
        expect(recorded).toMatchObject({
          op: "insert",
          version: 1,
          rdbId: rdb,
          schemaName: "sales",
          tableName: "orders",
          after: { id: { text: "4" }, label: { text: "Device order" } },
        });

        await author.restart();
        const reopenedRows = A.waitForResponse((response) => {
          if (!response.url().endsWith("/api/commands/table.rows"))
            return false;
          const input = response.request().postDataJSON();
          return (
            input.rdb === rdb &&
            input.branch === branch &&
            input.local_changes?.length === 1
          );
        });
        await A.reload();
        await expect(
          A.getByText("Device order", { exact: true }),
        ).toBeVisible();
        expect(
          (await reopenedRows).request().postDataJSON().local_changes,
        ).toEqual(saved.changes);
        await expect(
          A.getByRole("button", { name: "Review changes", exact: true }),
        ).toBeVisible();
        await A.screenshot({ path: info.outputPath("reopened-issue.png") });
        await B.reload();
        await expect(originalGrid).toHaveAttribute("aria-rowcount", "3");
        await expect(B.getByText("Device order", { exact: true })).toHaveCount(
          0,
        );

        await add.click();
        await expect(dialog).toBeVisible();
        await invoke(b, "rdb.update", {
          rdbId: rdb,
          connection: warehouse.reader,
        });
        await expect(
          A.getByText("This database connection is read-only.", {
            exact: true,
          }),
        ).toBeVisible();
        await expect(dialog).toHaveCount(0);
        await expect(add).toHaveCount(0);
        await A.screenshot({ path: info.outputPath("read-only.png") });
        await invoke(b, "rdb.update", {
          rdbId: rdb,
          connection: warehouse.writer,
        });
        await add.click();
        await expect(dialog).toBeVisible();
        await invoke(b, "rdb.removeMember", { rdbId: rdb, memberId: a.id });
        await expect(dialog).toHaveCount(0);
        await expect(add).toHaveCount(0);
        await expect(A.getByText("Device order", { exact: true })).toHaveCount(
          0,
        );
        expect(inserts).toHaveLength(1);
        expect(records).toHaveLength(1);
        expect(await author.list(branch, rdb)).toEqual(saved);
        expect((await reader.list(branch, rdb)).changes).toEqual([]);
        const original = await invoke(b, "table.rows", table);
        expect(original.rows.map((row) => row.values.id).sort()).toEqual([
          "1",
          "2",
          "3",
        ]);
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              rdb,
              branch,
              targetId: recorded.targetId,
              id: recorded.id,
              version: recorded.version,
              originalRows: original.rows.length,
              insertRequests: inserts.length,
              deviceRecordRequests: records.length,
            },
            null,
            2,
          ),
        );
      } finally {
        try {
          await Promise.all([
            authorContext.close(),
            readerContext.close(),
            warehouse.close(),
          ]);
        } finally {
          if (previousDataDir === undefined)
            delete process.env.WORK_SYSTEM_DATA_DIR;
          else process.env.WORK_SYSTEM_DATA_DIR = previousDataDir;
        }
      }
    },
    { liveEvents: true },
  );
});
