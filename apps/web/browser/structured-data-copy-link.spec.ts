import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function moreButton(page: Page) {
  return page
    .locator('[data-frame-menu-header] [data-slot="tab-header"]')
    .getByRole("button", { name: "More", exact: true });
}

async function openMore(page: Page) {
  const more = moreButton(page);
  await expect(more).toHaveCount(1);
  await more.click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  return menu;
}

async function copyAddress(page: Page, expected: string) {
  const command = page.getByRole("menuitem", {
    name: "Copy link",
    exact: true,
  });
  await expect(command).toHaveCount(1);
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await command.click();
  const read = () => page.evaluate(() => navigator.clipboard.readText());
  await expect.poll(read).toBe(expected);
  return read();
}

test("08 Schema and Table More copy addresses that a second member can reopen", async ({
  browser,
}, info) => {
  await withInsertFixture(async ({ a, b, origin, author, reader }) => {
    const owner = await browser.newContext({
      viewport: { width: 1424, height: 860 },
    });
    const recipient = await browser.newContext();
    try {
      await owner.grantPermissions(["clipboard-read", "clipboard-write"], {
        origin,
      });
      const A = await openSession(
        owner,
        origin,
        a.state.headers,
        author.discovery,
      );
      const B = await openSession(
        recipient,
        origin,
        b.state.headers,
        reader.discovery,
      );
      const schema = `${origin}/data/workspace/schemas/public`;
      const table = `${schema}/tables/web_input`;
      await A.bringToFront();
      await A.goto(schema);
      await openMore(A);
      const copiedSchema = await copyAddress(A, schema);
      await B.goto(copiedSchema);
      await expect(B).toHaveURL(schema);
      await expect(
        B.getByText("web_input", { exact: true }).first(),
      ).toBeVisible();

      await A.bringToFront();
      await A.goto(table);
      const tableMenu = await openMore(A);
      const structureItems = tableMenu.getByRole("menuitem").filter({
        hasText: /^(Copy link|(Rename table|Edit description|Delete table)…)$/,
      });
      await expect(structureItems).toHaveText([
        "Copy link",
        "Rename table…",
        "Edit description…",
        "Delete table…",
      ]);
      await A.screenshot({ path: info.outputPath("table-more-1424.png") });
      const copiedTable = await copyAddress(A, table);
      await A.getByRole("tab", { name: "Structure", exact: true }).click();
      for (const width of [710, 480]) {
        await A.setViewportSize({ width, height: 860 });
        const menu = await openMore(A);
        await expect(
          menu.getByRole("menuitem", {
            name: "Edit description…",
            exact: true,
          }),
        ).toBeVisible();
        await A.screenshot({
          path: info.outputPath(`table-more-${width}.png`),
        });
        await copyAddress(A, table);
      }
      await B.goto(copiedTable);
      await expect(B).toHaveURL(table);
      await expect(B.getByText("Existing", { exact: true })).toBeVisible();
      await B.screenshot({ path: info.outputPath("linked-table.png") });
      await writeFile(
        info.outputPath("receipt.json"),
        JSON.stringify({ copiedSchema, copiedTable }, null, 2),
      );
    } finally {
      await Promise.all([owner.close(), recipient.close()]);
    }
  });
});
