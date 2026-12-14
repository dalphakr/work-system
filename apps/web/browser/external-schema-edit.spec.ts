import { expect, type Locator, type Page, test } from "@playwright/test";
import { openExternalRdbFixture } from "../../server/test/external-rdb.fixture.mjs";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function posted(page: Page, command: string) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith("/" + command) &&
      response.request().method() === "POST",
  );
}

test("08 DX-05 an external RDB creates, renames and deletes schemas on Original and the shown schemas follow", async ({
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
        const pg = warehouse.warehouse;
        await pg`create schema archive authorization qa_writer`;
        await pg`create table archive.notes(id int primary key)`;
        await pg`alter table archive.notes owner to qa_writer`;
        await pg`insert into archive.notes values (1),(2)`;
        const { rdbId: rdb } = await invoke(b, "rdb.connect", {
          name: "warehouse",
          display_name: "Warehouse",
          connection: warehouse.writer,
          visibility: "private",
          included_schemas: ["sales", "archive"],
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
        const database = origin + "/data/warehouse";
        await A.setViewportSize({ width: 1424, height: 860 });
        await B.setViewportSize({ width: 1424, height: 860 });
        await B.goto(database);
        const schemas = B.locator('[data-slot="database-screen"]');
        await expect(
          schemas.getByRole("button", { name: /^archive/ }),
        ).toBeVisible();

        async function record(
          open: () => Promise<void>,
          fill: (dialog: Locator) => Promise<void>,
          action: string,
          screenshot?: string,
        ) {
          await open();
          const dialog = A.getByRole("dialog");
          await fill(dialog);
          if (screenshot) {
            for (const width of [1424, 710, 480]) {
              await A.setViewportSize({ width, height: 860 });
              await A.screenshot({
                path: info.outputPath(screenshot + "-light-" + width + ".png"),
              });
            }
            await A.setViewportSize({ width: 1424, height: 860 });
          }
          const recorded = posted(A, "local.data.record");
          await dialog
            .getByRole("button", { name: action, exact: true })
            .click();
          expect((await recorded).ok()).toBe(true);
          await expect(dialog).toHaveCount(0);
        }
        const openSchemaMenu = (schema: string, item: string) => async () => {
          await A.goto(database + "/schemas/" + schema);
          await A.locator('[data-slot="schema-screen"]')
            .getByRole("button", { name: "More", exact: true })
            .click();
          await A.getByRole("menuitem", { name: item, exact: true }).click();
        };
        await record(
          async () => {
            await A.goto(database);
            await A.getByRole("button", { name: "New schema", exact: true })
              .first()
              .click();
          },
          (dialog) => dialog.getByLabel("Schema name").fill("staging"),
          "Create schema",
          "new-schema",
        );
        await record(
          openSchemaMenu("sales", "Rename…"),
          async (dialog) => {
            await expect(dialog).toContainText(
              "The schema is renamed when you apply the changes.",
            );
            await dialog.getByLabel("Schema name").fill("sales_v2");
          },
          "Rename schema",
          "rename-schema",
        );
        await record(
          openSchemaMenu("archive", "Delete schema…"),
          async (dialog) => {
            await expect(dialog).toContainText(
              "The schema and all of its tables and rows will be removed when you apply the changes.",
            );
          },
          "Delete schema",
          "delete-schema",
        );
        await expect
          .poll(async () => (await author.list("original", rdb)).changes.length)
          .toBe(4);

        await A.goto(database + "/local-changes/original");
        const apply = A.locator('[data-slot="local-changes-screen"]').getByRole(
          "button",
          { name: "Apply changes", exact: true },
        );
        await expect(apply).toBeEnabled();
        await apply.click();
        const dialog = A.getByRole("dialog");
        await expect(dialog).toContainText("Rename schema sales to sales_v2");
        await expect(dialog).toContainText(
          "Delete schema archive and its table",
        );
        await dialog
          .getByRole("listitem")
          .filter({ hasText: "Delete schema archive" })
          .getByLabel("Type archive to confirm.", { exact: true })
          .fill("archive");
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 860 });
          await A.screenshot({
            path: info.outputPath("apply-schemas-light-" + width + ".png"),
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
            await pg`select nspname::text as name from pg_namespace
              where nspname in ('sales','sales_v2','archive','staging') order by 1`
          ).map((row) => row.name),
        ).toEqual(["sales_v2", "staging"]);
        expect(
          (await invoke(b, "rdb.get", { rdbId: rdb })).included_schemas,
        ).toEqual(["sales_v2", "staging"]);
        await B.reload();
        for (const name of [/^sales_v2/, /^staging/])
          await expect(schemas.getByRole("button", { name })).toBeVisible();
        await expect(
          schemas.getByRole("button", { name: /^archive/ }),
        ).toHaveCount(0);
        await B.screenshot({ path: info.outputPath("reader-schemas.png") });

        // Without CREATE on the database the server refuses, and the dialog
        // shows why.
        await pg`revoke create on database warehouse from qa_writer`;
        await openSchemaMenu("sales_v2", "Rename…")();
        const rename = A.getByRole("dialog");
        await rename.getByLabel("Schema name").fill("sales_v3");
        await rename
          .getByRole("button", { name: "Rename schema", exact: true })
          .click();
        await expect(
          rename.getByText("This database connection can't change the schema."),
        ).toBeVisible();
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 860 });
          await A.screenshot({
            path: info.outputPath("schema-forbidden-light-" + width + ".png"),
          });
        }
        expect((await author.list("original", rdb)).changes).toHaveLength(0);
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
