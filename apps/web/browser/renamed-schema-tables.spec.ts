import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { dataUploadReceipt } from "@work-system/protocol/data-pulls";
import { trackOriginalTables } from "../../../packages/db/src/original-row-edits";
import { openSession } from "./device-data-session";
import { captureSchemaWidths } from "./schema-rename-screenshots";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function posted(page: Page, command: string) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith(`/${command}`) &&
      response.request().method() === "POST",
  );
}

test("renamed schema supports New table (sidebar + schema screen + cross-new-table FK), description edit, table delete, renamed schema delete, restart, PR Diff, and merge", async ({
  browser,
}, info) => {
  const shotsDir = process.env.P283_EVIDENCE_SCREENSHOTS_DIR;
  if (shotsDir) await mkdir(shotsDir, { recursive: true });
  const shotPath = (name: string) =>
    shotsDir ? join(shotsDir, name) : info.outputPath(name);

  await withInsertFixture(
    async ({ a, b, db, rdb, origin, author, reader, invoke }) => {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create schema s_rt`;
        await tx`create table s_rt.orders (id int primary key, title text not null)`;
        await tx`insert into s_rt.orders values (1, 'Alpha')`;
        await tx`create table s_rt.legacy (id int primary key, note text)`;
        await tx`insert into s_rt.legacy values (1, 'old')`;
        await tx`create schema s_del`;
        await tx`create table s_del.temp_logs (id int primary key, body text)`;
        await tx`insert into s_del.temp_logs values (1, 'bye')`;
      });
      await invoke(a, "rdb.refreshStructure", { rdbId: rdb });
      const tracking = await trackOriginalTables(db.$client);
      expect(tracking.skipped.failed).toBe(0);

      const writer = await browser.newContext({
        viewport: { width: 1424, height: 860 },
      });
      const reviewer = await browser.newContext({
        viewport: { width: 1424, height: 860 },
      });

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
        const database = `${origin}/data/workspace`;

        // 1. Open s_rt on FLOW-001 and rename s_rt -> s_rt_v2.
        await A.goto(`${database}/schemas/s_rt?branch=FLOW-001`);
        await A.getByRole("button", {
          name: "Structured Data",
          exact: true,
        }).click();
        const sidebarNav = A.getByRole("navigation", {
          name: "Structured Data",
        });
        await sidebarNav.getByRole("button", { name: "Original" }).click();
        await A.getByRole("option", { name: /FLOW-001/ }).click();

        const schemaScreen = A.locator('[data-slot="schema-screen"]');
        await expect(schemaScreen).toContainText("orders");
        await schemaScreen
          .getByRole("button", { name: "More", exact: true })
          .click();
        await A.getByRole("menuitem", {
          name: "Rename…",
          exact: true,
        }).click();
        const renameDialog = A.getByRole("dialog");
        await renameDialog.getByLabel("Schema name").fill("s_rt_v2");
        const renameCalc = posted(A, "schema.rename");
        const renameRec = posted(A, "local.data.record");
        await renameDialog
          .getByRole("button", { name: "Rename schema", exact: true })
          .click();
        expect((await renameCalc).ok()).toBe(true);
        expect((await renameRec).ok()).toBe(true);
        await expect(renameDialog).toHaveCount(0);
        await expect(A).toHaveURL(
          `${database}/schemas/s_rt_v2?branch=FLOW-001`,
        );
        await expect(
          sidebarNav.getByRole("button", { name: "Schema: s_rt_v2" }),
        ).toBeVisible();

        // 2. Verify SchemaDetails More menu has New table & Delete schema… enabled.
        await schemaScreen
          .getByRole("button", { name: "More", exact: true })
          .click();
        await expect(
          A.getByRole("menuitem", { name: "New table", exact: true }),
        ).toBeEnabled();
        await expect(
          A.getByRole("menuitem", { name: "Delete schema…", exact: true }),
        ).toBeEnabled();
        await A.keyboard.press("Escape");

        // 3. Click sidebar `+ New table` and verify NewTableDialog opens for the NEW schema name `s_rt_v2`.
        await sidebarNav
          .getByRole("button", { name: "New table", exact: true })
          .click();
        const newTableDialog = A.getByRole("dialog", {
          name: "New table in s_rt_v2",
        });
        await expect(
          newTableDialog.getByRole("heading", { name: "New table in s_rt_v2" }),
        ).toBeVisible();
        await A.screenshot({
          path: shotPath("a-sidebar-new-table-dialog-1424.png"),
        });
        await newTableDialog.getByLabel("Name", { exact: true }).fill("items");
        await newTableDialog
          .getByLabel(/Description/)
          .fill("Line items in renamed schema");
        await newTableDialog
          .getByRole("button", { name: "Add column", exact: true })
          .click();
        const colNames = newTableDialog.getByLabel("Column name");
        const colTypes = newTableDialog.getByLabel("Type");
        await colNames.nth(2).fill("order_id");
        await colTypes.nth(2).fill("integer");
        await A.getByRole("option", { name: "integer", exact: true }).click();
        await newTableDialog
          .getByRole("button", { name: "Add reference", exact: true })
          .nth(2)
          .click();
        const popover = A.locator('[data-slot="popover-content"]');
        await popover.locator('[data-slot="select-trigger"]').nth(0).click();
        await expect(
          A.getByRole("option", { name: "s_rt_v2.orders", exact: true }),
        ).toBeVisible();
        await A.getByRole("option", {
          name: "s_rt_v2.orders",
          exact: true,
        }).click();
        await popover.locator('[data-slot="select-trigger"]').nth(1).click();
        await A.getByRole("option", { name: "id", exact: true }).click();
        await A.keyboard.press("Escape");
        await expect(popover).toHaveCount(0);

        const createItemsCalc = posted(A, "table.create");
        const createItemsRec = posted(A, "local.data.record");
        await newTableDialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        expect((await createItemsCalc).ok()).toBe(true);
        expect((await createItemsRec).ok()).toBe(true);
        await expect(newTableDialog).toHaveCount(0);
        await expect(schemaScreen).toContainText("items");
        await expect(
          sidebarNav.getByRole("button", { name: /^items\b/ }),
        ).toBeVisible();

        // 4. Create a second table `item_notes` from SchemaDetails More -> New table referencing `s_rt_v2.items`.
        await schemaScreen
          .getByRole("button", { name: "More", exact: true })
          .click();
        await A.getByRole("menuitem", {
          name: "New table",
          exact: true,
        }).click();
        const secondDialog = A.getByRole("dialog", {
          name: "New table in s_rt_v2",
        });
        await secondDialog
          .getByLabel("Name", { exact: true })
          .fill("item_notes");
        await secondDialog
          .getByRole("button", { name: "Add column", exact: true })
          .click();
        const secondNames = secondDialog.getByLabel("Column name");
        const secondTypes = secondDialog.getByLabel("Type");
        await secondNames.nth(2).fill("item_id");
        await secondTypes.nth(2).fill("bigint");
        await A.getByRole("option", { name: "bigint", exact: true }).click();
        await secondDialog
          .getByRole("button", { name: "Add reference", exact: true })
          .nth(2)
          .click();
        const secondPopover = A.locator('[data-slot="popover-content"]');
        await secondPopover
          .locator('[data-slot="select-trigger"]')
          .nth(0)
          .click();
        await expect(
          A.getByRole("option", { name: "s_rt_v2.items", exact: true }),
        ).toBeVisible();
        await A.getByRole("option", {
          name: "s_rt_v2.items",
          exact: true,
        }).click();
        await secondPopover
          .locator('[data-slot="select-trigger"]')
          .nth(1)
          .click();
        await A.getByRole("option", { name: "id", exact: true }).click();
        await A.keyboard.press("Escape");
        await expect(secondPopover).toHaveCount(0);

        const createNotesCalc = posted(A, "table.create");
        const createNotesRec = posted(A, "local.data.record");
        await secondDialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        expect((await createNotesCalc).ok()).toBe(true);
        expect((await createNotesRec).ok()).toBe(true);
        await expect(secondDialog).toHaveCount(0);
        await expect(schemaScreen).toContainText("item_notes");
        await captureSchemaWidths(
          A,
          shotPath,
          "a-renamed-schema-with-new-tables",
        );

        // 5. Open newly created `s_rt_v2.items` and verify c4 row edit block stays intact.
        await schemaScreen.getByRole("button", { name: "items" }).click();
        await expect(A).toHaveURL(
          `${database}/schemas/s_rt_v2/tables/items?branch=FLOW-001`,
        );
        await expect(
          A.getByText(
            "Rows can't be added, edited, or deleted while the schema rename is pending.",
          ),
        ).toBeVisible();

        // 6. Edit description on `s_rt_v2.orders`.
        await A.goto(
          `${database}/schemas/s_rt_v2/tables/orders?branch=FLOW-001`,
        );
        await A.locator('[data-frame-menu-header] [data-slot="tab-header"]')
          .getByRole("button", { name: "More", exact: true })
          .click();
        await A.getByRole("menuitem", {
          name: "Edit description…",
          exact: true,
        }).click();
        const descDialog = A.getByRole("dialog", {
          name: "Edit description",
          exact: true,
        });
        await descDialog
          .getByRole("textbox", { name: "Description", exact: true })
          .fill("Orders in renamed schema");
        const descCalc = posted(A, "comment.set");
        const descRec = posted(A, "local.data.record");
        await descDialog
          .getByRole("button", { name: "Save changes", exact: true })
          .click();
        expect((await descCalc).ok()).toBe(true);
        expect((await descRec).ok()).toBe(true);
        await expect(descDialog).toHaveCount(0);

        // 7. Delete table `s_rt_v2.legacy`.
        await A.goto(
          `${database}/schemas/s_rt_v2/tables/legacy?branch=FLOW-001`,
        );
        await A.locator('[data-frame-menu-header] [data-slot="tab-header"]')
          .getByRole("button", { name: "More", exact: true })
          .click();
        await A.getByRole("menuitem", {
          name: "Delete table…",
          exact: true,
        }).click();
        const dropDialog = A.getByRole("dialog", {
          name: "Delete table legacy?",
        });
        const dropCalc = posted(A, "table.drop");
        const dropRec = posted(A, "local.data.record");
        await dropDialog
          .getByRole("button", { name: "Delete table", exact: true })
          .click();
        expect((await dropCalc).ok()).toBe(true);
        expect((await dropRec).ok()).toBe(true);
        await expect(dropDialog).toHaveCount(0);
        await expect(
          A.getByRole("region", { name: "Deleted values" }).getByText("old"),
        ).toBeVisible();

        // 8. Rename s_del -> s_del_v2 and then delete the renamed schema `s_del_v2`.
        await A.goto(`${database}/schemas/s_del?branch=FLOW-001`);
        await expect(schemaScreen).toContainText("temp_logs");
        await schemaScreen
          .getByRole("button", { name: "More", exact: true })
          .click();
        await A.getByRole("menuitem", {
          name: "Rename…",
          exact: true,
        }).click();
        const delRenameDialog = A.getByRole("dialog");
        await delRenameDialog.getByLabel("Schema name").fill("s_del_v2");
        const delRenCalc = posted(A, "schema.rename");
        const delRenRec = posted(A, "local.data.record");
        await delRenameDialog
          .getByRole("button", { name: "Rename schema", exact: true })
          .click();
        expect((await delRenCalc).ok()).toBe(true);
        expect((await delRenRec).ok()).toBe(true);
        await expect(delRenameDialog).toHaveCount(0);
        await expect(A).toHaveURL(
          `${database}/schemas/s_del_v2?branch=FLOW-001`,
        );

        await schemaScreen
          .getByRole("button", { name: "More", exact: true })
          .click();
        await A.getByRole("menuitem", {
          name: "Delete schema…",
          exact: true,
        }).click();
        const deleteSchemaDialog = A.getByRole("dialog");
        const delSchemaCalc = posted(A, "schema.drop");
        const delSchemaRec = posted(A, "local.data.record");
        await deleteSchemaDialog
          .getByRole("button", { name: "Delete schema", exact: true })
          .click();
        expect((await delSchemaCalc).ok()).toBe(true);
        expect((await delSchemaRec).ok()).toBe(true);
        await expect(deleteSchemaDialog).toHaveCount(0);

        // 9. Restart device Runtime and confirm persisted changes survive.
        await author.restart();
        const persisted = (await author.list()).changes;
        expect(persisted.length).toBeGreaterThanOrEqual(7);

        // 10. Upload PR from Local changes.
        await A.goto(`${database}/local-changes/FLOW-001`);
        await expect(
          A.locator('[data-slot="data-structure-diff"]').first(),
        ).toBeVisible();
        await A.getByRole("button", {
          name: "Open issue",
          exact: true,
        }).click();
        const reply = A.getByRole("textbox", { name: "Reply..." });
        await reply.click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        await reply.fill("Renamed schema table create/comment/drop and delete");
        await A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        }).click();
        const upload = posted(A, "local.data.upload");
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const uploaded = await upload;
        expect(uploaded.ok()).toBe(true);
        const { requestId: pullId } = dataUploadReceipt.parse(
          await uploaded.json(),
        );

        // 11. Reviewer B inspects PR Diff, approves, and merges.
        await B.goto(`${origin}/#/pull-request/${pullId}`);
        const dataChanges = B.getByRole("region", { name: "Data changes" });
        const itemsDiffResp = posted(B, "dataDiff.get");
        await dataChanges
          .getByRole("button", { name: "items", exact: true })
          .click();
        expect((await itemsDiffResp).ok()).toBe(true);
        await expect(
          B.locator('[data-slot="data-structure-diff"]'),
        ).toContainText("order_id");
        await captureSchemaWidths(
          B,
          shotPath,
          "b-pr-diff-renamed-schema-new-table",
        );

        const approve = posted(B, "thread.create");
        await B.getByRole("button", { name: "Approve", exact: true }).click();
        expect((await approve).ok()).toBe(true);
        const merge = posted(B, "pullRequest.merge");
        await B.getByRole("button", {
          name: "Merge pull request",
          exact: true,
        }).click();
        expect((await merge).ok()).toBe(true);

        // 12. Verify merged Original DB state.
        await invoke(a, "rdb.refreshStructure", { rdbId: rdb });
        const { schemas: finalSchemas } = await invoke(a, "schema.list", {
          rdb,
        });
        const schemaNames = finalSchemas.map((s: { name: string }) => s.name);
        expect(schemaNames).toContain("s_rt_v2");
        expect(schemaNames).not.toContain("s_rt");
        expect(schemaNames).not.toContain("s_del");
        expect(schemaNames).not.toContain("s_del_v2");

        const { tables: finalTables } = await invoke(a, "table.list", {
          rdb,
          schema: "s_rt_v2",
        });
        const tableNames = finalTables.map((t: { name: string }) => t.name);
        expect(tableNames).toContain("orders");
        expect(tableNames).toContain("items");
        expect(tableNames).toContain("item_notes");
        expect(tableNames).not.toContain("legacy");

        const ordersDesc = await invoke(a, "table.describe", {
          rdb,
          schema: "s_rt_v2",
          table: "orders",
        });
        expect(ordersDesc.description).toBe("Orders in renamed schema");
      } finally {
        await writer.close();
        await reviewer.close();
      }
    },
    { readerIsMember: true, liveEvents: true },
  );
});
