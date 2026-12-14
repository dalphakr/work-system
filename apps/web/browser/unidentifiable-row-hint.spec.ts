import { expect, type Page, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function row(page: Page, label: string) {
  return page
    .locator('[data-slot="table-screen"] [data-slot="data-row"]')
    .filter({
      has: page
        .locator('[data-slot="data-cell"][data-column="label"]')
        .getByText(label, { exact: true }),
    });
}

test("08 DE-03 a row its UNIQUE key can't identify explains why it can't be edited", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, rdb, db, origin, author, invoke, prepareRowTracking }) => {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.unique_rows (code text unique, label text)`;
        await tx`insert into public.unique_rows(code, label) values ('A', 'keyed'), (null, 'keyless')`;
      });
      await invoke(a, "rdb.refreshStructure", { rdbId: rdb });
      await prepareRowTracking("unique_rows");
      const context = await browser.newContext({
        viewport: { width: 1424, height: 900 },
      });
      try {
        const A = await openSession(
          context,
          origin,
          a.state.headers,
          author.discovery,
        );
        const database = `${origin}/data/workspace`;
        await A.goto(database);
        const picker = A.locator('[data-slot="data-branch-selector"]').first();
        if (!(await picker.isVisible()))
          await A.getByRole("button", { name: "Structured Data", exact: true })
            .first()
            .click();
        await picker.getByRole("button").first().click();
        await A.getByPlaceholder("Search issues").fill("FLOW-001");
        await A.getByRole("option", { name: /FLOW-001/ }).click();
        await A.goto(
          `${database}/schemas/public/tables/unique_rows?branch=FLOW-001`,
        );
        const hint = A.getByText(
          "This row can't be identified for this change.",
        );
        const keyless = row(A, "keyless");
        await expect(keyless).toBeVisible();

        await row(A, "keyed")
          .locator('[data-slot="data-cell"][data-column="label"]')
          .dblclick();
        await expect(hint).toHaveCount(0);
        await A.keyboard.press("Escape");

        await keyless
          .locator('[data-slot="data-cell"][data-column="label"]')
          .dblclick();
        await expect(hint.first()).toBeVisible();
        await A.screenshot({ path: info.outputPath("cell-hint-1424.png") });
        await expect(keyless.getByRole("checkbox")).toBeDisabled();
        for (const width of [710, 480]) {
          await A.setViewportSize({ width, height: 900 });
          await keyless
            .locator('[data-slot="data-cell"][data-column="label"]')
            .dblclick();
          await expect(hint.first()).toBeVisible();
          await A.screenshot({
            path: info.outputPath(`cell-hint-${width}.png`),
          });
        }
      } finally {
        await context.close();
      }
    },
  );
});
