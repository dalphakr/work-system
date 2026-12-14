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
const writes =
  "update sales.orders set label = 'edited' where id = 1;\n" +
  "insert into sales.orders (id, label) values (4, 'added');\n" +
  "delete from sales.orders where id = 2";

async function shot(page: Page, dirs: string[], name: string) {
  for (const dir of dirs) {
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: join(dir, name), animations: "disabled" });
  }
}

async function openFromTable(page: Page, url: string) {
  await page.goto(url);
  await page
    .locator("[data-frame-menu-header]")
    .getByRole("button", { name: "More", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Open in SQL editor" }).click();
  await expect(input(page)).toHaveValue('SELECT * FROM "sales"."orders";');
}

test("DX-05 external PostgreSQL SQL writes record on the Issue branch", async ({
  browser,
}, info) => {
  const dirs = [
    info.outputPath("evidence"),
    ...(process.env.EXTERNAL_RDB_SQL_EVIDENCE_DIR
      ? [process.env.EXTERNAL_RDB_SQL_EVIDENCE_DIR]
      : []),
  ];
  await withInsertFixture(
    async ({
      a,
      b,
      host,
      databaseDir,
      invoke,
      origin,
      author,
      reader,
      channelId,
    }) => {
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
        const { rdbId: rdb } = await invoke(a, "rdb.connect", {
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
        const issue = await invoke(a, "projects.issue.create", {
          channelId,
          title: "Clean up orders",
          body: "Edit the warehouse orders",
        });
        const { identifier } = await invoke(a, "projects.issue.get", {
          threadId: issue.threadId,
        });
        const [A, B] = await Promise.all([
          openSession(contexts[0], origin, a.state.headers, author.discovery),
          openSession(contexts[1], origin, b.state.headers, reader.discovery),
        ]);

        // Original of a database that requires review asks for an Issue.
        await openFromTable(
          A,
          `${origin}/data/warehouse/schemas/sales/tables/orders`,
        );
        await input(A).fill(writes);
        await run(A).click();
        await expect(
          result(A).getByRole("button", { name: "Choose issue" }),
        ).toBeVisible();
        await shot(A, dirs, "external-sql-review-required-1424-light.png");

        await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
        await openFromTable(
          A,
          `${origin}/data/warehouse/schemas/sales/tables/orders`,
        );
        await input(A).fill(
          "update sales.orders set label = 'original edit' where id = 1",
        );
        await run(A).click();
        await expect(result(A)).toContainText(
          "1 change added to local changes",
        );
        expect((await author.list("original", rdb)).changes).toHaveLength(1);
        await shot(A, dirs, "external-sql-original-written-1424-light.png");

        // On the Issue branch the batch runs on a copy and records its rows.
        await openFromTable(
          A,
          `${origin}/data/warehouse/schemas/sales/tables/orders?branch=${identifier}`,
        );
        await expect(
          editor(A).getByText(identifier, { exact: true }).filter({
            visible: true,
          }),
        ).toBeVisible();
        await input(A).fill(writes);
        await run(A).click();
        await expect(
          result(A).getByText("3 changes added to local changes"),
        ).toBeVisible();
        const recorded = await author.list(issue.threadId, rdb);
        expect(recorded.changes).toHaveLength(3);
        await expect
          .poll(
            async () =>
              (
                await warehouse.warehouse`select count(*)::int as n from sales.orders where label = 'edited'`
              )[0]?.n,
          )
          .toBe(0);
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 900 });
          await expect(run(A)).toBeInViewport({ ratio: 1 });
          await shot(A, dirs, `external-sql-written-${width}-light.png`);
        }
        await A.setViewportSize({ width: 1424, height: 900 });

        // A later read on the branch sees the recorded rows.
        await input(A).fill("select id, label from sales.orders order by id");
        await run(A).click();
        await expect(
          result(A).getByRole("cell", { name: "added" }),
        ).toBeVisible();
        await expect(result(A)).toContainText("3 rows");
        await shot(A, dirs, "external-sql-branch-read-1424-light.png");

        // The floating tab keeps the Issue branch and its rows.
        const tab = A.locator(".ws-tab").filter({ hasText: "SQL · Warehouse" });
        await tab.last().click({ button: "right" });
        await A.getByRole("menuitem", { name: "Move to floating tab" }).click();
        const floating = A.locator('[data-slot="floating-tab-dialog"]');
        await expect(floating).toBeVisible();
        await floating.getByRole("button", { name: /^Run/ }).click();
        await expect(
          floating.getByRole("cell", { name: "added" }),
        ).toBeVisible();
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 900 });
          await expect(floating).toBeVisible();
          await shot(
            A,
            dirs,
            `external-sql-branch-floating-${width}-light.png`,
          );
        }

        // A read-only connection can't write on the branch.
        await openFromTable(
          B,
          `${origin}/data/warehouse_read/schemas/sales/tables/orders?branch=${identifier}`,
        );
        await input(B).fill("delete from sales.orders where id = 3");
        await run(B).click();
        await expect(
          result(B).getByText("This database connection is read-only."),
        ).toBeVisible();
        await shot(B, dirs, "external-sql-read-only-write-1424-light.png");
      } finally {
        await Promise.all(contexts.map((context) => context.close()));
        await warehouse.close();
      }
    },
  );
});
