import { expect, type Page, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function posted(page: Page, command: string) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith("/" + command) &&
      response.request().method() === "POST",
  );
}

test("08 DE-02 P-309 a Column added on an Issue branch with an RDB enum type edits with a Select", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, rdb, db, origin, author, invoke, prepareRowTracking }) => {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create type public.mood as enum ('calm', 'busy')`;
      });
      await invoke(a, "rdb.refreshStructure", { rdbId: rdb });
      const listed = await invoke(a, "schema.list", { rdb });
      expect(listed.enum_types).toContainEqual({
        schema: "public",
        name: "mood",
        labels: ["calm", "busy"],
      });
      await prepareRowTracking("web_input");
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
        await A.goto(
          `${origin}/data/workspace/schemas/public/tables/web_input?branch=FLOW-001`,
        );
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        await A.getByRole("button", {
          name: "Add column",
          exact: true,
        }).click();
        const dialog = A.getByRole("dialog", {
          name: "Add column",
          exact: true,
        });
        await dialog.getByLabel("Name", { exact: true }).fill("feeling");
        await dialog.getByLabel("Type").fill("mood");
        await expect(
          A.getByRole("option", { name: "mood", exact: true }),
        ).toBeVisible();
        await A.screenshot({ path: info.outputPath("type-options-1424.png") });
        await A.getByRole("option", { name: "mood", exact: true }).click();
        const record = posted(A, "local.data.record");
        await dialog.getByRole("button", { name: "Add", exact: true }).click();
        expect((await record).ok()).toBe(true);
        await expect(dialog).toHaveCount(0);

        await A.getByRole("tab", { name: "Data", exact: true }).click();
        const cell = A.locator(
          '[data-slot="table-screen"] [data-slot="data-row"]',
        )
          .filter({ hasText: "Existing" })
          .locator('[data-slot="data-cell"][data-column="feeling"]');
        await expect(cell).toBeVisible();
        await cell.dblclick();
        await expect(
          A.getByRole("option", { name: "busy", exact: true }),
        ).toBeVisible();
        await A.screenshot({ path: info.outputPath("enum-select-1424.png") });
        const updating = posted(A, "row.update");
        await A.getByRole("option", { name: "busy", exact: true }).click();
        const update = await updating;
        expect(update.ok(), await update.text()).toBe(true);
        expect(update.request().postDataJSON().values).toEqual({
          feeling: "busy",
        });
        await expect(cell).toHaveText("busy");
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 900 });
          await A.screenshot({ path: info.outputPath(`table-${width}.png`) });
        }
      } finally {
        await context.close();
      }
    },
  );
});
