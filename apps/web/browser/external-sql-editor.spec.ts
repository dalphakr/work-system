import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { openExternalRdbFixture } from "../../server/test/external-rdb.fixture.mjs";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

const editor = (page: Page) => page.locator('[data-slot="sql-editor-screen"]');
const input = (page: Page) =>
  editor(page).getByRole("textbox", { name: "SQL" });
const result = (page: Page) => editor(page).locator('[data-slot="sql-result"]');
const run = (page: Page) => editor(page).getByRole("button", { name: /^Run/ });

async function shot(page: Page, dirs: string[], name: string) {
  for (const dir of dirs) {
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: join(dir, name), animations: "disabled" });
  }
}

async function openFromTable(page: Page, origin: string, rdb: string) {
  await page.goto(`${origin}/data/${rdb}/schemas/sales/tables/orders`);
  await page
    .locator("[data-frame-menu-header]")
    .getByRole("button", { name: "More", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Open in SQL editor" }).click();
  await expect(input(page)).toHaveValue('SELECT * FROM "sales"."orders";');
}

test("DX-05 external PostgreSQL tables open the SQL editor and read the original", async ({
  browser,
}, info) => {
  const dirs = [
    info.outputPath("evidence"),
    ...(process.env.EXTERNAL_RDB_SQL_EVIDENCE_DIR
      ? [process.env.EXTERNAL_RDB_SQL_EVIDENCE_DIR]
      : []),
  ];
  await withInsertFixture(
    async ({ a, b, host, databaseDir, invoke, origin, author, reader }) => {
      const warehouse = await openExternalRdbFixture({
        host,
        dir: databaseDir,
      });
      const contexts = await Promise.all(
        Array.from({ length: 2 }, () =>
          browser.newContext({ viewport: { width: 1424, height: 900 } }),
        ),
      );
      try {
        await invoke(a, "rdb.connect", {
          name: "warehouse",
          display_name: "Warehouse",
          connection: warehouse.writer,
          visibility: "public",
          included_schemas: ["sales"],
        });
        await invoke(b, "rdb.connect", {
          name: "warehouse_read",
          display_name: "Warehouse read",
          connection: warehouse.reader,
          visibility: "public",
          included_schemas: ["sales"],
        });
        const [A, B] = await Promise.all([
          openSession(contexts[0], origin, a.state.headers, author.discovery),
          openSession(contexts[1], origin, b.state.headers, reader.discovery),
        ]);

        // A writable connection: the Table menu opens the editor on Warehouse.
        await openFromTable(A, origin, "warehouse");
        await run(A).click();
        await expect(
          result(A).getByRole("cell", { name: "first" }),
        ).toBeVisible();
        await expect(result(A)).toContainText("3 rows");
        // DX-07: a row added outside Work System shows on the next run.
        await warehouse.warehouse`insert into sales.orders values (4, 'outside')`;
        await run(A).click();
        await expect(
          result(A).getByRole("cell", { name: "outside" }),
        ).toBeVisible();
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 900 });
          await expect(run(A)).toBeInViewport({ ratio: 1 });
          await shot(A, dirs, `external-sql-read-${width}-light.png`);
        }
        await A.setViewportSize({ width: 1424, height: 900 });
        // A schema outside the registration does not resolve.
        await input(A).fill("select * from public.orders");
        await run(A).click();
        await expect(result(A)).toContainText(
          "This statement isn't allowed in Work System.",
        );
        await shot(A, dirs, "external-sql-not-allowed-1424-light.png");

        // The editor moves to a floating tab and keeps reading Warehouse.
        await input(A).fill("select id, label from sales.orders order by id");
        const tab = A.locator(".ws-tab").filter({ hasText: "Warehouse" });
        await tab.first().click({ button: "right" });
        await A.getByRole("menuitem", { name: "Move to floating tab" }).click();
        const floating = A.locator('[data-slot="floating-tab-dialog"]');
        await expect(floating).toBeVisible();
        await floating.getByRole("button", { name: /^Run/ }).click();
        await expect(
          floating.getByRole("cell", { name: "outside" }),
        ).toBeVisible();
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 900 });
          await expect(floating).toBeVisible();
          await shot(A, dirs, `external-sql-floating-${width}-light.png`);
        }

        // A read-only connection still reads through the SQL editor.
        await openFromTable(B, origin, "warehouse_read");
        await run(B).click();
        await expect(
          result(B).getByRole("cell", { name: "outside" }),
        ).toBeVisible();
        await shot(B, dirs, "external-sql-read-only-connection-1424-light.png");
      } finally {
        await Promise.all(contexts.map((context) => context.close()));
        await warehouse.close();
      }
    },
  );
});
