import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { rdbCommands } from "@work-system/protocol/rdb";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { openExternalRdbFixture } from "../../server/test/external-rdb.fixture.mjs";
import { fixtureDatabase } from "./rdb-fixture";

async function saveShot(page: Page, dirs: string[], name: string) {
  for (const dir of dirs) {
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: join(dir, name), animations: "disabled" });
  }
}

test("DC-01~DC-08 external PostgreSQL Comments Drawer, row threads, floating tab and 1424/710/480 light layouts", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const reader = await browser.newContext({ baseURL: workspaceURL });
  const sql = await fixtureDatabase(workspaceDataDir);
  const ext = await openExternalRdbFixture();
  const evidenceDirs = [
    info.outputPath("evidence"),
    ...(process.env.EXTERNAL_RDB_CHANNELS_EVIDENCE_DIR
      ? [process.env.EXTERNAL_RDB_CHANNELS_EVIDENCE_DIR]
      : []),
  ];

  try {
    await setupAccounts(owner.request, reader.request, modelProvider);
    const { workspace, member } = await invoke(
      owner.request,
      accountCommands.getSession,
      {},
    );

    const { rdbId: pubRdb } = await invoke(owner.request, rdbCommands.connect, {
      name: "warehouse",
      display_name: "Warehouse",
      visibility: "public",
      connection: ext.writer,
      included_schemas: ["sales"],
    });
    await invoke(owner.request, rdbCommands.connect, {
      name: "secret_warehouse",
      display_name: "Secret Warehouse",
      visibility: "private",
      connection: ext.writer,
      included_schemas: ["sales"],
    });

    await sql`
      insert into work_system_internal.metric_views(id, workspace_id, rdb_id, name, yaml, updated_by)
      values (
        ${randomUUID()}::uuid,
        ${workspace.id}::uuid,
        ${pubRdb}::uuid,
        'sales_metrics',
        ${"base: sales.orders\nmetrics:\n  order_count:\n    sql: count(*)\n"},
        ${member.id}
      )
    `;

    const [ownerPage, readerPage] = await Promise.all([
      owner.newPage(),
      reader.newPage(),
    ]);
    await ownerPage.setViewportSize({ width: 1424, height: 860 });
    await readerPage.setViewportSize({ width: 1424, height: 860 });

    // 1. Reader cannot access private external RDB comments.
    await readerPage.goto("/data/secret_warehouse/comments");
    await expect(
      readerPage.getByText("This page doesn't exist or you don't have access."),
    ).toBeVisible();

    // 2. Owner opens external Table -> right-click row 1 -> Comment on row.
    await ownerPage.goto("/data/warehouse/schemas/sales/tables/orders");
    const firstCell = ownerPage.getByText("first", { exact: true });
    await expect(firstCell).toBeVisible();
    const tableCommentsBtn = ownerPage
      .locator('[data-slot="table-screen"]')
      .getByRole("button", { name: "Comments", exact: true });
    await expect(tableCommentsBtn).toHaveText("0");

    await firstCell.click({ button: "right" });
    await ownerPage
      .getByRole("menuitem", { name: "Comment on row", exact: true })
      .click();

    const drawer = ownerPage.locator('[data-slot="drawer-tab"]:visible');
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText("orders · 1");

    const editor = drawer.getByRole("textbox", {
      name: "Comment on orders",
      exact: true,
    });
    await editor.fill("External row 1 comment from Owner");
    await drawer.getByRole("button", { name: "Send", exact: true }).click();
    await expect(drawer).toContainText("External row 1 comment from Owner");

    // Verify row thread count badge appears on row 1 and Table Comments count updates to 1.
    await expect(tableCommentsBtn).toHaveText("1");
    await drawer.getByRole("button", { name: "Close", exact: true }).click();
    await expect(drawer).toHaveCount(0);
    const rowThreadButton = ownerPage.getByRole("button", {
      name: "1 threads on this row",
      exact: true,
    });
    await expect(rowThreadButton).toBeVisible();
    await rowThreadButton.click();
    await expect(drawer).toBeVisible();
    await expect(drawer.locator('[data-slot="row-filter"]')).toContainText(
      "Row 1",
    );

    // Capture Drawer screenshots at 1424, 710, 480 in light mode.
    for (const width of [1424, 710, 480]) {
      await ownerPage.setViewportSize({ width, height: 860 });
      await expect(drawer).toBeVisible();
      await saveShot(
        ownerPage,
        evidenceDirs,
        `external-table-row-drawer-${width}-light.png`,
      );
    }

    // 3. Reader opens public external Table Comments -> sees Join bar -> joins -> posts reply/comment.
    await readerPage.goto("/data/warehouse/schemas/sales/tables/orders");
    await expect(
      readerPage.getByRole("button", { name: "Comments", exact: true }),
    ).toHaveText("1");
    await readerPage
      .getByRole("button", { name: "Comments", exact: true })
      .click();
    const readerDrawer = readerPage.locator('[data-slot="drawer-tab"]:visible');
    await expect(readerDrawer).toContainText(
      "External row 1 comment from Owner",
    );
    await expect(readerDrawer).toContainText("Join Warehouse to comment");
    await readerDrawer
      .getByRole("button", { name: "Join database", exact: true })
      .click();
    await expect(
      readerDrawer.getByRole("textbox", {
        name: "Comment on orders",
        exact: true,
      }),
    ).toBeVisible();

    // 4. Verify RDB Overview, Schema, and Metric View Comments buttons & Drawers work on external RDB.
    await ownerPage.setViewportSize({ width: 1424, height: 860 });

    await ownerPage.goto("/data/warehouse");
    const rdbCommentsBtn = ownerPage
      .getByRole("region", { name: "Database details" })
      .getByRole("button", { name: "Comments", exact: true });
    await expect(rdbCommentsBtn).toBeVisible();
    await rdbCommentsBtn.click();
    await expect(drawer).toContainText("sales.orders");
    await saveShot(
      ownerPage,
      evidenceDirs,
      "external-rdb-overview-drawer-1424-light.png",
    );

    await ownerPage.goto("/data/warehouse/schemas/sales");
    const schemaCommentsBtn = ownerPage.getByRole("button", {
      name: "Comments",
      exact: true,
    });
    await expect(schemaCommentsBtn).toBeVisible();
    await schemaCommentsBtn.click();
    await expect(drawer).toContainText("sales.orders");
    await saveShot(
      ownerPage,
      evidenceDirs,
      "external-schema-drawer-1424-light.png",
    );

    await ownerPage.goto("/data/warehouse/metrics/sales_metrics");
    const metricCommentsBtn = ownerPage.getByLabel("Comments", { exact: true });
    await expect(metricCommentsBtn).toHaveText("0");
    await metricCommentsBtn.click();
    await expect(drawer).toContainText("sales_metrics");
    await expect(drawer).toContainText("No comments yet");
    const metricEditor = drawer.getByRole("textbox", {
      name: "Comment on sales_metrics",
      exact: true,
    });
    await metricEditor.fill("External metric view comment");
    await drawer.getByRole("button", { name: "Send", exact: true }).click();
    await expect(drawer).toContainText("External metric view comment");
    await expect(metricCommentsBtn).toHaveText("1");
    await saveShot(
      ownerPage,
      evidenceDirs,
      "external-metric-view-drawer-1424-light.png",
    );

    // 5. Open external Table Comments in a Floating tab and capture 1424, 710, 480 in light mode.
    await ownerPage.goto(
      "/data/warehouse/schemas/sales/tables/orders/comments",
    );
    await expect(
      ownerPage.getByText("External row 1 comment from Owner"),
    ).toBeVisible();
    const activeTab = ownerPage
      .locator(".ws-tab")
      .getByRole("button", { name: "orders | Comments", exact: true });
    await activeTab.click({ button: "right" });
    await ownerPage
      .getByRole("menuitem", { name: "Move to floating tab" })
      .click();
    const floating = ownerPage.locator('[data-slot="floating-tab-dialog"]');
    await expect(floating).toBeVisible();
    await expect(floating).toContainText("External row 1 comment from Owner");

    for (const width of [1424, 710, 480]) {
      await ownerPage.setViewportSize({ width, height: 860 });
      await expect(floating).toBeVisible();
      await saveShot(
        ownerPage,
        evidenceDirs,
        `external-table-comments-floating-${width}-light.png`,
      );
    }
  } finally {
    await Promise.all([owner.close(), reader.close(), ext.close()]);
  }
});
