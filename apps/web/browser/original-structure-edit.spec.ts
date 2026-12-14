import { expect, type Page, test } from "@playwright/test";
import { previewDarkTokens } from "./dark-preview";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function posted(page: Page, command: string) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith("/" + command) &&
      response.request().method() === "POST",
  );
}

const tableMore = (page: Page) =>
  page
    .locator('[data-frame-menu-header] [data-slot="tab-header"]')
    .getByRole("button", { name: "More", exact: true })
    .click();

test("08 DE-14 Original with Require review off edits structure, applies it, and B sees the new column and the deleted table", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, rdb, origin, author, reader, invoke, setRequireReview }) => {
      await setRequireReview(false);
      const writer = await browser.newContext();
      const reviewer = await browser.newContext();
      try {
        const A = await openSession(
          writer,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(
          reviewer,
          origin,
          b.state.headers,
          reader.discovery,
        );
        const base = origin + "/data/workspace/schemas/public/tables";
        await A.setViewportSize({ width: 1424, height: 860 });
        await A.goto(base + "/web_input");
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        const add = A.getByRole("button", { name: "Add column", exact: true });
        await expect(add).toBeEnabled();
        await add.click();
        const addDialog = A.getByRole("dialog", {
          name: "Add column",
          exact: true,
        });
        await addDialog.getByLabel("Name", { exact: true }).fill("segment");
        const calculated = posted(A, "table.alter");
        await addDialog
          .getByRole("button", { name: "Add", exact: true })
          .click();
        expect((await calculated).request().postDataJSON()).toMatchObject({
          branch: "original",
        });
        await expect
          .poll(async () => (await author.list("original")).changes.length)
          .toBe(1);

        await A.goto(base + "/people");
        await tableMore(A);
        await A.getByRole("menuitem", {
          name: "Delete table…",
          exact: true,
        }).click();
        const dropDialog = A.getByRole("dialog", {
          name: "Delete table people?",
        });
        await expect(dropDialog).toContainText(
          "Record the deletion of public.people in your local changes. The table and its rows will be removed when you apply the changes.",
        );
        await dropDialog
          .getByRole("button", { name: "Delete table", exact: true })
          .click();
        await expect(A).toHaveURL(/\/local-changes\/original/);
        await expect
          .poll(async () => (await author.list("original")).changes.length)
          .toBe(2);

        const screen = A.locator('[data-slot="local-changes-screen"]');
        const apply = screen.getByRole("button", {
          name: "Apply changes",
          exact: true,
        });
        await expect(apply).toBeEnabled();
        await apply.click();
        const dialog = A.getByRole("dialog");
        await expect(dialog).toContainText(
          "Add column segment to public.web_input",
        );
        await expect(dialog).toContainText("Delete table public.people");
        const confirm = dialog.getByRole("button", {
          name: "Apply",
          exact: true,
        });
        await expect(confirm).toBeDisabled();
        await dialog
          .getByRole("listitem")
          .filter({ hasText: "Delete table public.people" })
          .getByLabel("Type people to confirm.", { exact: true })
          .fill("people");
        await expect(confirm).toBeEnabled();
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 860 });
          await A.screenshot({
            path: info.outputPath("apply-structure-light-" + width + ".png"),
          });
        }
        await previewDarkTokens(A, true);
        await A.screenshot({
          path: info.outputPath("apply-structure-dark-480.png"),
        });
        await previewDarkTokens(A, false);
        await A.setViewportSize({ width: 1424, height: 860 });
        await confirm.click();
        await expect(dialog).toHaveCount(0);
        await expect
          .poll(async () => (await author.list("original")).changes.length)
          .toBe(0);

        const described = await invoke(b, "table.describe", {
          rdb,
          schema: "public",
          table: "web_input",
        });
        expect(
          described.columns.map((c: { name: string }) => c.name),
        ).toContain("segment");
        const tables = await invoke(b, "table.list", { rdb, schema: "public" });
        expect(
          tables.tables.map((t: { name: string }) => t.name),
        ).not.toContain("people");
        await B.goto(base + "/web_input");
        await B.getByRole("tab", { name: "Structure", exact: true }).click();
        await expect(
          B.getByText("segment", { exact: true }).first(),
        ).toBeVisible();
        await B.screenshot({ path: info.outputPath("reader-structure.png") });
      } finally {
        await writer.close();
        await reviewer.close();
      }
    },
    { original: true, readerIsMember: true, liveEvents: true },
  );
});

test("08 DE-13 6 Original with Require review on keeps structure edits closed", async ({
  browser,
}) => {
  await withInsertFixture(
    async ({ a, origin, author, setRequireReview }) => {
      await setRequireReview(true);
      const writer = await browser.newContext();
      try {
        const A = await openSession(
          writer,
          origin,
          a.state.headers,
          author.discovery,
        );
        await A.goto(
          origin + "/data/workspace/schemas/public/tables/web_input",
        );
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        await expect(
          A.getByRole("button", {
            name: "Add column",
            exact: true,
            disabled: false,
          }),
        ).toHaveCount(0);
        await tableMore(A);
        await expect(
          A.getByRole("menuitem", { name: "Delete table…", exact: true }),
        ).toBeDisabled();
      } finally {
        await writer.close();
      }
    },
    { original: true },
  );
});

test("08 DE-14 Original with Require review off renames one schema and deletes another in one apply", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      db,
      rdb,
      origin,
      author,
      reader,
      invoke,
      setRequireReview,
    }) => {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create schema sales`;
        await tx`create table sales.orders (n int)`;
        await tx`create schema archive_old`;
        await tx`create table archive_old.notes (n int)`;
      });
      await invoke(a, "rdb.refreshStructure", { rdbId: rdb });
      await setRequireReview(false);
      const writer = await browser.newContext();
      const reviewer = await browser.newContext();
      try {
        const A = await openSession(
          writer,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(
          reviewer,
          origin,
          b.state.headers,
          reader.discovery,
        );
        const database = origin + "/data/workspace";
        await A.setViewportSize({ width: 1424, height: 860 });
        await B.setViewportSize({ width: 1424, height: 860 });
        await B.goto(database);
        const schemas = B.locator('[data-slot="database-screen"]');
        await expect(
          schemas.getByRole("button", { name: /^archive_old/ }),
        ).toBeVisible();

        async function recordOnOriginal(
          schema: string,
          item: string,
          fill: (dialog: ReturnType<Page["getByRole"]>) => Promise<void>,
          action: string,
        ) {
          await A.goto(database + "/schemas/" + schema);
          await A.locator('[data-slot="schema-screen"]')
            .getByRole("button", { name: "More", exact: true })
            .click();
          await A.getByRole("menuitem", { name: item, exact: true }).click();
          const dialog = A.getByRole("dialog");
          await fill(dialog);
          const recorded = posted(A, "local.data.record");
          await dialog
            .getByRole("button", { name: action, exact: true })
            .click();
          expect((await recorded).ok()).toBe(true);
          await expect(dialog).toHaveCount(0);
        }
        await recordOnOriginal(
          "sales",
          "Rename…",
          async (dialog) => {
            await expect(dialog).toContainText(
              "The schema is renamed when you apply the changes.",
            );
            await dialog.getByLabel("Schema name").fill("sales_v2");
          },
          "Rename schema",
        );
        await recordOnOriginal(
          "archive_old",
          "Delete schema…",
          async (dialog) => {
            await expect(dialog).toContainText(
              "The schema and all of its tables and rows will be removed when you apply the changes.",
            );
          },
          "Delete schema",
        );
        await expect
          .poll(async () => (await author.list("original")).changes.length)
          .toBe(3);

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
          "Delete schema archive_old and its table",
        );
        const confirm = dialog.getByRole("button", {
          name: "Apply",
          exact: true,
        });
        await expect(confirm).toBeDisabled();
        await dialog
          .getByRole("listitem")
          .filter({ hasText: "Delete schema archive_old" })
          .getByLabel("Type archive_old to confirm.", { exact: true })
          .fill("archive_old");
        await expect(confirm).toBeEnabled();
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 860 });
          await A.screenshot({
            path: info.outputPath("apply-schemas-light-" + width + ".png"),
          });
        }
        await previewDarkTokens(A, true);
        await A.screenshot({
          path: info.outputPath("apply-schemas-dark-480.png"),
        });
        await previewDarkTokens(A, false);
        await A.setViewportSize({ width: 1424, height: 860 });
        await confirm.click();
        await expect(dialog).toHaveCount(0);
        await expect
          .poll(async () => (await author.list("original")).changes.length)
          .toBe(0);

        await expect(
          schemas.getByRole("button", { name: /^sales_v2/ }),
        ).toBeVisible();
        await expect(
          schemas.getByRole("button", { name: /^archive_old/ }),
        ).toHaveCount(0);
        const moved = await invoke(b, "table.list", {
          rdb,
          schema: "sales_v2",
        });
        expect(moved.tables.map((t: { name: string }) => t.name)).toContain(
          "orders",
        );
        await B.screenshot({ path: info.outputPath("reader-schemas.png") });
      } finally {
        await writer.close();
        await reviewer.close();
      }
    },
    { original: true, readerIsMember: true, liveEvents: true },
  );
});
