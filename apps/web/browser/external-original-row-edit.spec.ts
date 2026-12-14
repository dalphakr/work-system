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

test("08 DX-05 / DE-13 edits external rows on Original and applies them with Require review off", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, host, databaseDir, invoke, origin, author, reader }) => {
      const warehouse = await openExternalRdbFixture({
        host,
        dir: databaseDir,
      });
      const authorContext = await browser.newContext();
      const readerContext = await browser.newContext();
      const previousDataDir = process.env.WORK_SYSTEM_DATA_DIR;
      process.env.WORK_SYSTEM_DATA_DIR = databaseDir;
      const warehouseRows = async () =>
        (
          await warehouse.warehouse`select id::text, label from sales.orders order by orders.id`
        ).map((r: { id: string; label: string | null }) => [r.id, r.label]);
      try {
        const { rdbId: rdb } = await invoke(b, "rdb.connect", {
          name: "warehouse",
          display_name: "Warehouse",
          connection: warehouse.writer,
          visibility: "private",
          included_schemas: ["sales"],
        });
        await invoke(b, "rdb.addMembers", { rdbId: rdb, memberIds: [a.id] });
        await invoke(b, "rdb.update", { rdbId: rdb, require_review: false });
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
        await A.setViewportSize({ width: 1424, height: 820 });
        await Promise.all([
          A.goto(origin + warehouseOrdersPath),
          B.goto(origin + warehouseOrdersPath),
        ]);
        await expect(cell(A, "1", "label")).toHaveText("first");

        // Cell edit on Original records a device change; the warehouse waits for Apply.
        const observing = posted(A, "row.beginEdit");
        await cell(A, "1", "label").dblclick();
        const observed = await observing;
        expect(observed.ok(), await observed.text()).toBe(true);
        expect(observed.request().postDataJSON()).toMatchObject({
          branch: "original",
        });
        const editor = cell(A, "1", "label").locator("input").first();
        await expect(editor).toBeVisible();
        const updating = posted(A, "row.update");
        await editor.fill("Edited on Original");
        await editor.press("Enter");
        const updated = await updating;
        expect(updated.ok(), await updated.text()).toBe(true);
        await expect
          .poll(async () => (await author.list("original", rdb)).changes.length)
          .toBe(1);
        await expect(cell(A, "1", "label")).toHaveText("Edited on Original");

        await dataRow(A, "2").getByRole("checkbox").click();
        const deleting = posted(A, "row.delete");
        await A.locator('[data-slot="table-toolbar"]')
          .getByRole("button", { name: "Delete rows", exact: true })
          .click();
        const deleted = await deleting;
        expect(deleted.ok(), await deleted.text()).toBe(true);
        await expect
          .poll(async () => (await author.list("original", rdb)).changes.length)
          .toBe(2);
        await expect(cell(A, "1", "label")).toHaveText("Edited on Original");
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 820 });
          await A.screenshot({
            path: info.outputPath(`original-edited-${width}.png`),
          });
        }
        await A.setViewportSize({ width: 1424, height: 820 });
        expect(await warehouseRows()).toEqual([
          ["1", "first"],
          ["2", null],
          ["3", "last"],
        ]);
        await B.reload();
        await expect(cell(B, "1", "label")).toHaveText("first");
        await expect(dataRow(B, "2")).toBeVisible();

        await A.goto(origin + "/data/warehouse/local-changes/original");
        const screen = A.locator('[data-slot="local-changes-screen"]');
        const apply = screen.getByRole("button", {
          name: "Apply changes",
          exact: true,
        });
        await expect(apply).toBeEnabled();
        await apply.click();
        const dialog = A.getByRole("dialog");
        await expect(dialog).toContainText("Apply 2 changes to Warehouse?");
        await expect(dialog).toContainText("Delete 1 row");
        // Let the dialog finish opening before the captures.
        await A.waitForTimeout(300);
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 820 });
          await A.screenshot({
            path: info.outputPath(`original-apply-${width}.png`),
          });
        }
        await A.setViewportSize({ width: 1424, height: 820 });
        await dialog
          .getByRole("button", { name: "Apply", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        await expect
          .poll(async () => (await author.list("original", rdb)).changes.length)
          .toBe(0);
        expect(await warehouseRows()).toEqual([
          ["1", "Edited on Original"],
          ["3", "last"],
        ]);

        await B.goto(origin + warehouseOrdersPath);
        await expect(cell(B, "1", "label")).toHaveText("Edited on Original");
        await expect(dataRow(B, "2")).toHaveCount(0);
        await B.screenshot({ path: info.outputPath("original-reader.png") });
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
