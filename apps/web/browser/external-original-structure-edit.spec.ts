import { expect, type Page, test } from "@playwright/test";
import { openExternalRdbFixture } from "../../server/test/external-rdb.fixture.mjs";
import { openSession } from "./device-data-session";
import { warehouseOrdersPath } from "./external-table-issue-insert";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function posted(page: Page, command: string) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith("/" + command) &&
      response.request().method() === "POST",
  );
}

test("08 DX-05 an external RDB with Require review off records a new column on Original and applies it", async ({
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
      try {
        const { rdbId: rdb } = await invoke(b, "rdb.connect", {
          name: "warehouse",
          display_name: "Warehouse",
          connection: warehouse.writer,
          visibility: "private",
          included_schemas: ["sales"],
        });
        await invoke(b, "rdb.addMembers", { rdbId: rdb, memberIds: [a.id] });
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
        await A.setViewportSize({ width: 1424, height: 860 });
        await A.goto(origin + warehouseOrdersPath);
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        const add = A.getByRole("button", { name: "Add column", exact: true });
        await expect(
          A.getByText(
            "Changes to Warehouse go through pull requests. Choose an issue to edit.",
          ),
        ).toBeVisible();
        await expect(add).toHaveCount(0);
        await A.screenshot({
          path: info.outputPath("review-required-1424.png"),
        });

        await invoke(b, "rdb.update", { rdbId: rdb, require_review: false });
        await A.reload();
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        await expect(add).toBeEnabled();
        await add.click();
        const addDialog = A.getByRole("dialog", {
          name: "Add column",
          exact: true,
        });
        await addDialog.getByLabel("Name", { exact: true }).fill("segment");
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 860 });
          await A.screenshot({
            path: info.outputPath("add-column-light-" + width + ".png"),
          });
        }
        await A.setViewportSize({ width: 1424, height: 860 });
        const calculated = posted(A, "table.alter");
        await addDialog
          .getByRole("button", { name: "Add", exact: true })
          .click();
        expect((await calculated).request().postDataJSON()).toMatchObject({
          rdb,
          branch: "original",
        });
        await expect
          .poll(async () => (await author.list("original", rdb)).changes.length)
          .toBe(1);
        expect(
          (
            await warehouse.warehouse`select count(*)::int n from information_schema.columns
              where table_schema='sales' and table_name='orders' and column_name='segment'`
          )[0].n,
        ).toBe(0);

        await A.goto(origin + "/data/warehouse/local-changes/original");
        const screen = A.locator('[data-slot="local-changes-screen"]');
        const apply = screen.getByRole("button", {
          name: "Apply changes",
          exact: true,
        });
        await expect(apply).toBeEnabled();
        await apply.click();
        const dialog = A.getByRole("dialog");
        await expect(dialog).toContainText(
          "Add column segment to sales.orders",
        );
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 860 });
          await A.screenshot({
            path: info.outputPath("apply-light-" + width + ".png"),
          });
        }
        await A.setViewportSize({ width: 1424, height: 860 });
        await dialog
          .getByRole("button", { name: "Apply", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        await expect
          .poll(async () => (await author.list("original", rdb)).changes.length)
          .toBe(0);
        expect(
          (
            await warehouse.warehouse`select count(*)::int n from information_schema.columns
              where table_schema='sales' and table_name='orders' and column_name='segment'`
          )[0].n,
        ).toBe(1);

        await B.goto(origin + warehouseOrdersPath);
        await B.getByRole("tab", { name: "Structure", exact: true }).click();
        await expect(
          B.getByText("segment", { exact: true }).first(),
        ).toBeVisible();
        await B.screenshot({ path: info.outputPath("reader-structure.png") });

        // A connection that may write rows but doesn't own the table gets the
        // server's refusal in the dialog.
        await warehouse.warehouse`create table sales.shared(id int primary key)`;
        await warehouse.warehouse`grant select, insert, update, delete on sales.shared to qa_writer`;
        await A.goto(origin + "/data/warehouse/schemas/sales/tables/shared");
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        await add.click();
        await addDialog.getByLabel("Name", { exact: true }).fill("segment");
        await addDialog
          .getByRole("button", { name: "Add", exact: true })
          .click();
        await expect(
          addDialog.getByText(
            "This database connection can't change the table structure.",
          ),
        ).toBeVisible();
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 860 });
          await A.screenshot({
            path: info.outputPath("ddl-forbidden-light-" + width + ".png"),
          });
        }
        await A.setViewportSize({ width: 1424, height: 860 });
        expect((await author.list("original", rdb)).changes).toHaveLength(0);

        // A read-only connection keeps structure edits closed with the reason.
        await invoke(b, "rdb.update", {
          rdbId: rdb,
          connection: warehouse.reader,
        });
        await A.goto(origin + warehouseOrdersPath);
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        await expect(
          A.getByText("This database connection is read-only.", {
            exact: true,
          }),
        ).toBeVisible();
        await expect(add).toHaveCount(0);
        await A.screenshot({ path: info.outputPath("read-only-1424.png") });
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
