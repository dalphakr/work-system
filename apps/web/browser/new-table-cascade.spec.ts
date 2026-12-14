import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { captureSchemaWidths } from "./schema-rename-screenshots";
import { withInsertFixture } from "./table-insert.fixture.mjs";

if (existsSync("/Applications/Google Chrome.app"))
  test.use({ channel: "chrome" });

test("Delete rows in an Issue-created parent clears the pending child's reference", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, origin, author, rdb, branch, invoke }) => {
      const context = await browser.newContext();
      try {
        const page = await openSession(
          context,
          origin,
          a.state.headers,
          author.discovery,
        );
        const parent = "pending_parent",
          child = "pending_child";
        for (const table of [parent, child]) {
          const calculated = await invoke(a, "table.create", {
            rdb,
            branch,
            schema: "public",
            table,
            local_changes: (await author.list()).changes,
            columns: [
              { name: "id", type: "integer", primaryKey: true },
              { name: "label", type: "text" },
              ...(table === child
                ? [
                    {
                      name: "parent_id",
                      type: "integer",
                      nullable: true,
                      references: {
                        schema: "public",
                        table: parent,
                        column: "id",
                        onDelete: "SET NULL" as const,
                      },
                    },
                  ]
                : []),
            ],
          });
          await author.recordCalculated(calculated.changes);
          const create = (await author.list()).changes.find(
            (c) => c.op === "structure" && c.tableName === table,
          );
          if (!create) throw Error("Missing table creation");
          const { id, version, targetId } = create;
          const inserted = await invoke(a, "row.insert", {
            rdb,
            branch,
            schema: "public",
            table,
            createdTable: { id, version, targetId },
            local_changes: (await author.list()).changes,
            values:
              table === parent
                ? { id: "1", label: "Parent to delete" }
                : { id: "2", label: "Child to keep", parent_id: "1" },
          });
          await author.recordCalculated(inserted.changes);
        }
        const base = origin + "/data/workspace/schemas/public/tables/";
        await page.goto(base + parent + "?branch=FLOW-001");
        const row = page
          .locator('[data-slot="data-row"]')
          .filter({ hasText: "Parent to delete" });
        await row.getByRole("checkbox").click();
        const recorded = page.waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            r.url().endsWith("/local.data.record"),
        );
        await page
          .getByRole("button", { name: "Delete rows", exact: true })
          .click();
        expect((await recorded).ok()).toBe(true);
        await expect(row).toHaveCount(0);
        await author.restart();
        await page.goto(base + child + "?branch=FLOW-001");
        const retained = page
          .locator('[data-slot="data-row"]')
          .filter({ hasText: "Child to keep" });
        await expect(retained.locator('[data-column="parent_id"]')).toHaveText(
          /NULL/i,
        );
        const shot = (name: string) => info.outputPath(name);
        await captureSchemaWidths(page, shot, "child-after-cascade");
        await page
          .getByRole("button", { name: "Collapse sidebar", exact: true })
          .click();
        await page
          .locator(".ws-top .ws-tab")
          .filter({ hasText: child })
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
          floating.getByText("Child to keep", { exact: true }),
        ).toBeVisible();
        await captureSchemaWidths(page, shot, "child-floating");
        const tab = page
          .getByRole("toolbar", { name: "Floating tabs" })
          .locator(".ws-tab")
          .filter({ hasText: child })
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
            .getByText("Child to keep", { exact: true }),
        ).toBeVisible();
        await captureSchemaWidths(page, shot, "child-drawer");
      } finally {
        await context.close();
      }
    },
    { gitAccess: false, readerIsMember: true },
  );
});
