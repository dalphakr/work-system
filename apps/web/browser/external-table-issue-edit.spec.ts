import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { openExternalRdbFixture } from "../../server/test/external-rdb.fixture.mjs";
import { openSession } from "./device-data-session";
import { warehouseOrdersPath } from "./external-table-issue-insert";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function dataRow(page: Page, id: string) {
  return page
    .locator('[data-slot="table-screen"] [data-slot="data-row"]')
    .filter({
      has: page
        .locator('[data-slot="data-cell"][data-column="id"]')
        .getByText(id, { exact: true }),
    });
}

function cell(page: Page, id: string, column: string) {
  return dataRow(page, id).locator(
    `[data-slot="data-cell"][data-column="${column}"]`,
  );
}

const posted = (page: Page, name: string) =>
  page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      r.url().endsWith(`/api/commands/${name}`),
  );

test("08 DX-05 edits and deletes external original rows on the author's Issue", async ({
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
        await Promise.all([
          A.goto(origin + warehouseOrdersPath),
          B.goto(origin + warehouseOrdersPath),
        ]);
        await A.getByRole("button", {
          name: "Choose issue",
          exact: true,
        }).click();
        await A.getByPlaceholder("Search issues").fill("FLOW-001");
        await A.getByRole("group", { name: "Issues", exact: true })
          .getByRole("option")
          .filter({ has: A.getByText("FLOW-001", { exact: true }) })
          .click();
        await expect(cell(A, "1", "label")).toHaveText("first");

        // Cell edit: beginEdit observes the external row by its key, then update.
        const observing = posted(A, "row.beginEdit");
        await cell(A, "1", "label").dblclick();
        const observed = await observing;
        expect(observed.ok(), await observed.text()).toBe(true);
        expect(observed.request().postDataJSON()).not.toHaveProperty(
          "editStamp",
        );
        const editor = cell(A, "1", "label").locator("input").first();
        await expect(editor).toBeVisible();
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 820 });
          await A.screenshot({ path: info.outputPath(`edit-${width}.png`) });
        }
        await A.setViewportSize({ width: 1424, height: 820 });
        const updating = posted(A, "row.update");
        await editor.fill("Edited on Issue");
        await editor.press("Enter");
        const updated = await updating;
        expect(updated.ok(), await updated.text()).toBe(true);
        await expect
          .poll(async () => (await author.list(branch, rdb)).changes.length)
          .toBe(1);
        await expect(cell(A, "1", "label")).toHaveText("Edited on Issue");

        // Row delete through the selection.
        await dataRow(A, "2").getByRole("checkbox").click();
        const deleting = posted(A, "row.delete");
        await A.locator('[data-slot="table-toolbar"]')
          .getByRole("button", { name: "Delete rows", exact: true })
          .click();
        const deleted = await deleting;
        expect(deleted.ok(), await deleted.text()).toBe(true);
        await expect
          .poll(async () => (await author.list(branch, rdb)).changes.length)
          .toBe(2);
        const saved = await author.list(branch, rdb);
        expect(saved.changes.map((c: { op: string }) => c.op)).toEqual([
          "update",
          "delete",
        ]);
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 820 });
          await A.screenshot({ path: info.outputPath(`edited-${width}.png`) });
        }

        // The reader's Original and the warehouse stay as they were.
        await B.reload();
        await expect(cell(B, "1", "label")).toHaveText("first");
        await expect(dataRow(B, "2")).toBeVisible();
        expect((await reader.list(branch, rdb)).changes).toEqual([]);
        const original = await invoke(b, "table.rows", table);
        expect(
          original.rows.map(
            (row: { values: Record<string, string | null> }) => [
              row.values.id,
              row.values.label,
            ],
          ),
        ).toEqual([
          ["1", "first"],
          ["2", null],
          ["3", "last"],
        ]);

        // 08 DX-05: a read-only connection turns row editing off.
        await invoke(b, "rdb.update", {
          rdbId: rdb,
          connection: warehouse.reader,
        });
        await A.reload();
        await expect(
          A.getByText("This database connection is read-only.", {
            exact: true,
          }),
        ).toBeVisible();
        await expect(dataRow(A, "3").getByRole("checkbox")).toHaveCount(0);
        await A.screenshot({ path: info.outputPath("read-only.png") });
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              rdb,
              branch,
              changes: saved.changes.map(
                (c: { op: string; id: string; version: number }) => ({
                  op: c.op,
                  id: c.id,
                  version: c.version,
                }),
              ),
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
