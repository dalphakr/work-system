import { expect, type Page } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { rdbCommands } from "@work-system/protocol/rdb";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { fixtureDatabase } from "./rdb-fixture";

function dragged(page: Page) {
  return page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File(["notes for the table"], "notes.txt", { type: "text/plain" }),
    );
    return transfer;
  });
}

// 01 I-17 (PM 가안): in a Table tab, files dragged over the comments Drawer cover only the
// comment list and composer; the table behind it never shows Drop files to attach.
test("Table comments Drawer shows the drop overlay only over its comments", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const other = await browser.newContext({ baseURL: workspaceURL });
  const sql = await fixtureDatabase(workspaceDataDir);
  try {
    await setupAccounts(owner.request, other.request, modelProvider);
    const { workspace } = await invoke(
      owner.request,
      accountCommands.getSession,
      {},
    );
    await sql`create schema sales`;
    await sql`create table sales.orders (id integer primary key, label text)`;
    await sql`insert into sales.orders values (1, 'Northwind')`;
    await invoke(owner.request, rdbCommands.refreshStructure, {
      rdbId: workspace.id,
    });

    const page = await owner.newPage();
    await page.goto("/data/workspace/schemas/sales/tables/orders");
    const screen = page.locator('[data-slot="table-screen"]');
    await screen.getByRole("button", { name: "Comments", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: "orders | Comments" });
    await expect(drawer).toBeVisible();
    const overlay = page.locator('[data-slot="composer-drop-overlay"]');

    // No channel yet: the first-comment composer.
    let files = await dragged(page);
    const empty = drawer.getByText("No comments yet", { exact: true });
    await empty.dispatchEvent("dragenter", { dataTransfer: files });
    await empty.dispatchEvent("dragover", { dataTransfer: files });
    await expect(overlay).toHaveCount(1);
    await expect(
      drawer.locator('[data-slot="composer-drop-overlay"]'),
    ).toHaveText("Drop files to attach");
    await page.screenshot({ path: info.outputPath("drawer-empty-1424.png") });
    await empty.dispatchEvent("dragleave", { dataTransfer: files });
    await expect(overlay).toHaveCount(0);

    await screen.dispatchEvent("dragenter", { dataTransfer: files });
    await screen.dispatchEvent("dragover", { dataTransfer: files });
    await expect(overlay).toHaveCount(0);
    await screen.dispatchEvent("dragleave", { dataTransfer: files });

    await empty.dispatchEvent("dragenter", { dataTransfer: files });
    await empty.dispatchEvent("drop", { dataTransfer: files });
    await expect(overlay).toHaveCount(0);
    const editor = drawer.getByRole("textbox", { name: "Comment on orders" });
    await expect(
      editor.getByRole("button", { name: "Download notes.txt" }),
    ).toBeVisible();
    await editor.press("End");
    await editor.pressSequentially(" first comment");
    await drawer.getByRole("button", { name: "Send", exact: true }).click();
    const posted = drawer
      .locator('[data-slot="thread-row"]')
      .filter({ hasText: "first comment" });
    await expect(posted).toBeVisible();

    // A channel with comments: the thread composer in the Drawer footer.
    await page.setViewportSize({ width: 784, height: 900 });
    files = await dragged(page);
    await posted.dispatchEvent("dragenter", { dataTransfer: files });
    await posted.dispatchEvent("dragover", { dataTransfer: files });
    await expect(
      drawer.locator('[data-slot="composer-drop-overlay"]'),
    ).toBeVisible();
    await page.screenshot({ path: info.outputPath("drawer-thread-784.png") });
    await posted.dispatchEvent("drop", { dataTransfer: files });
    await expect(overlay).toHaveCount(0);
    await expect(
      drawer
        .getByRole("textbox", { name: /Comment on orders|Message/ })
        .getByRole("button", { name: "Download notes.txt" }),
    ).toBeVisible();

    await screen.dispatchEvent("dragenter", { dataTransfer: files });
    await screen.dispatchEvent("dragover", { dataTransfer: files });
    await expect(overlay).toHaveCount(0);
  } finally {
    await sql.end();
    await owner.close();
    await other.close();
  }
});
