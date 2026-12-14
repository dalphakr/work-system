import { existsSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { captureSchemaWidths } from "./schema-rename-screenshots";
import { withInsertFixture } from "./table-insert.fixture.mjs";

if (existsSync("/Applications/Google Chrome.app"))
  test.use({ channel: "chrome" });
const recorded = (page: Page) =>
  page.waitForResponse(
    (r) =>
      r.request().method() === "POST" && r.url().endsWith("/local.data.record"),
  );
test("A branch-created key can be picked for an existing table and another member can edit rows on its published definition", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, rdb, branch, origin, author, reader, invoke }) => {
      const writer = await browser.newContext();
      const reviewer = await browser.newContext();
      try {
        const A = await openSession(
          writer,
          origin,
          a.state.headers,
          author.discovery,
        );
        const page = await openSession(
          reviewer,
          origin,
          b.state.headers,
          reader.discovery,
        );
        const parent = "pending_keys",
          child = "web_input";
        const base = origin + "/data/workspace/schemas/public/tables/";
        const url = (name: string) => base + name + "?branch=FLOW-001";
        const create = await invoke(a, "table.create", {
          rdb,
          branch,
          schema: "public",
          table: parent,
          local_changes: [],
          columns: [
            { name: "code", type: "text", primaryKey: true },
            { name: "label", type: "text" },
          ],
        });
        await author.recordCalculated(create.changes);
        await A.goto(url(child));
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        await A.getByRole("button", {
          name: "Add column",
          exact: true,
        }).click();
        const column = A.getByRole("dialog", {
          name: "Add column",
          exact: true,
        });
        await column.getByLabel("Name", { exact: true }).fill("parent_code");
        await column.getByRole("button", { name: "Add reference" }).click();
        const picker = A.locator('[data-slot="popover-content"]:visible');
        await picker.locator('[data-slot="select-trigger"]').nth(0).click();
        await A.getByRole("option", {
          name: "public." + parent,
          exact: true,
        }).click();
        await picker.locator('[data-slot="select-trigger"]').nth(1).click();
        await A.getByRole("option", { name: "code", exact: true }).click();
        const shot = (name: string) => info.outputPath(name);
        await captureSchemaWidths(A, shot, "add-reference");
        await A.keyboard.press("Escape");
        const add = recorded(A);
        await column.getByRole("button", { name: "Add", exact: true }).click();
        const added = await add;
        expect(added.ok(), await added.text()).toBe(true);
        await author.uploadNewPull("Published parent and foreign key");
        await page.goto(url(parent));
        await page
          .getByRole("button", { name: "Insert row", exact: true })
          .first()
          .click();
        const form = page.getByRole("dialog");
        await form.getByLabel(/^code /).fill("group-A");
        await form.getByLabel(/^label /).fill("Reader device");
        await captureSchemaWidths(page, shot, "published-insert");
        const inserting = recorded(page);
        await form.getByRole("button", { name: "Insert", exact: true }).click();
        const result = await inserting;
        expect(result.ok(), await result.text()).toBe(true);
        const row = page
          .locator('[data-slot="data-row"]')
          .filter({ hasText: "group-A" });
        const cell = row.locator('[data-column="label"]');
        await cell.dblclick();
        const input = cell.locator("input");
        await input.fill("Edited on reader device");
        await captureSchemaWidths(page, shot, "published-edit");
        const editing = recorded(page);
        await input.press("Enter");
        expect((await editing).ok()).toBe(true);
        await expect(cell).toHaveText("Edited on reader device");
        await reader.restart();
        await page.goto(url(child));
        await page
          .getByRole("button", { name: "Insert row", exact: true })
          .first()
          .click();
        await form.getByLabel(/^label /).fill("Reader child");
        await form.getByLabel(/^parent_code /).click();
        const search = page.waitForResponse((response) => {
          if (
            response.request().method() !== "POST" ||
            !response.url().endsWith("/table.rows")
          )
            return false;
          const request = response.request().postDataJSON();
          return (
            request.table === parent &&
            request.createdTable &&
            request.filters?.some(
              (f: { column: string; value: string }) =>
                f.column === "label" && f.value === "Edited on reader",
            )
          );
        });
        await page
          .getByPlaceholder("Search " + parent)
          .fill("Edited on reader");
        expect((await search).ok()).toBe(true);
        await page
          .getByRole("option", { name: /group-A.*Edited on reader device/ })
          .click();
        const adding = recorded(page);
        await form.getByRole("button", { name: "Insert", exact: true }).click();
        const linked = await adding;
        expect(linked.ok(), await linked.text()).toBe(true);
        await expect(
          page
            .locator('[data-slot="data-row"]')
            .filter({ hasText: "Reader child" }),
        ).toContainText("group-A");
        await page.goto(url(parent));
        await expect(cell).toHaveText("Edited on reader device");
        await page
          .getByRole("button", { name: "Collapse sidebar", exact: true })
          .click();
        await page
          .locator(".ws-top .ws-tab")
          .filter({ hasText: parent })
          .getByRole("button")
          .first()
          .click({ button: "right" });
        await page
          .getByRole("menuitem", { name: "Move to floating tab" })
          .click();
        const floating = page.locator(
          '[data-slot="floating-tab-dialog"]:visible',
        );
        await expect(
          floating.getByText("Edited on reader device", { exact: true }),
        ).toBeVisible();
        await captureSchemaWidths(page, shot, "reader-floating");
        const tab = page
          .getByRole("toolbar", { name: "Floating tabs" })
          .locator(".ws-tab")
          .filter({ hasText: parent })
          .getByRole("button")
          .first();
        await tab.click();
        await expect(floating).toBeHidden();
        const src = await tab.boundingBox(),
          pane = await page.locator(".ws-pane:visible").first().boundingBox();
        if (!src || !pane) throw Error("Missing floating tab or main pane");
        await page.mouse.move(src.x + src.width / 2, src.y + src.height / 2);
        await page.mouse.down();
        await page.mouse.move(
          pane.x + pane.width * 0.995,
          pane.y + pane.height / 2,
          { steps: 18 },
        );
        await page.mouse.up();
        await expect(
          page
            .locator('[data-slot="drawer-tab"]:visible')
            .getByText("Edited on reader device", { exact: true }),
        ).toBeVisible();
        await captureSchemaWidths(page, shot, "reader-drawer");
      } finally {
        await reviewer.close();
        await writer.close();
      }
    },
    { gitAccess: false, readerIsMember: true },
  );
});
