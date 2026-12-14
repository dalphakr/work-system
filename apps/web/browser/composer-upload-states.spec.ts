import { expect, type Locator, type Page } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { rdbCommands } from "@work-system/protocol/rdb";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { pasteFile } from "./paste-file";
import { fixtureDatabase } from "./rdb-fixture";

async function dragTo(page: Page, from: Locator, to: Locator, x: number) {
  const start = await from.boundingBox();
  const box = await to.boundingBox();
  if (!start || !box) throw Error("Expected a visible tab and drop target");
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * x, box.y + box.height / 2, {
    steps: 18,
  });
  await page.mouse.up();
}

// CS-01: each upload has one set of controls, in its body slot when placed.
test("composer uploads keep a single body slot across drop, paste, retry, cancel, and expiry", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const channel = await invoke(a.request, c.createChannel, {
      name: "uploads",
    });
    await invoke(a.request, c.createThread, {
      body: "Earlier thread",
      channelId: channel.id,
    });
    const page = await a.newPage();
    await page.setViewportSize({ width: 1424, height: 900 });

    const failFirst = Promise.withResolvers<void>();
    const holdPaste = Promise.withResolvers<void>();
    let mode: "fail-first" | "pass" | "hold-paste" | "fail-next" = "fail-first";
    await page.route("**/api/commands/attachment.upload", async (route) => {
      if (mode === "fail-first") {
        mode = "pass";
        await failFirst.promise;
        await route.abort();
        return;
      }
      if (mode === "hold-paste") {
        await holdPaste.promise;
        await route.abort();
        return;
      }
      if (mode === "fail-next") {
        mode = "pass";
        await route.abort();
        return;
      }
      await route.continue();
    });

    await page.goto(`/#/channel/${channel.id}`);
    const field = page.getByRole("textbox", { name: /Message/ });
    await expect(field).toBeVisible();
    const send = page.getByRole("button", { name: "Send", exact: true });
    const row = page
      .locator('[data-slot="thread-row"]')
      .filter({ hasText: "Earlier thread" });
    const listUpload = page.locator(
      '[data-slot="composer-upload-list"] [data-slot="composer-upload"]',
    );
    const bodyUpload = field.locator('[data-slot="composer-upload"]');

    const dragged = (name: string, content: string) =>
      page.evaluateHandle(
        (payload) => {
          const transfer = new DataTransfer();
          transfer.items.add(
            new File([payload.content], payload.name, {
              type: "text/plain",
            }),
          );
          return transfer;
        },
        { name, content },
      );

    // 1. Drag & drop upload -> uploading state only in the body slot.
    let files = await dragged("notes.txt", "notes for the team");
    await row.dispatchEvent("dragenter", { dataTransfer: files });
    await row.dispatchEvent("dragover", { dataTransfer: files });
    const overlay = page.locator('[data-slot="composer-drop-overlay"]');
    await expect(overlay).toHaveText("Drop files to attach");
    await page.screenshot({ path: info.outputPath("drop-overlay-1424.png") });
    await row.dispatchEvent("drop", { dataTransfer: files });
    await expect(overlay).toHaveCount(0);

    {
      const slot = bodyUpload;
      await expect(slot).toHaveAttribute("data-state", "uploading");
      await expect(slot).toContainText("notes.txt");
      await expect(
        slot.getByRole("button", { name: "Cancel uploading notes.txt" }),
      ).toBeVisible();
      await expect(slot).toHaveCount(1);
      await expect(listUpload).toHaveCount(0);
    }
    await expect(send).toBeDisabled();
    await expect(send).toHaveAttribute(
      "aria-description",
      "Wait for uploads to finish",
    );
    await send.hover();
    await expect(page.getByRole("tooltip")).toHaveText(
      "Wait for uploads to finish",
    );
    await page.screenshot({ path: info.outputPath("uploading-1424.png") });

    // 2. Abort request -> failed state only in the body slot -> Try again from BODY slot.
    failFirst.resolve();
    {
      const slot = bodyUpload;
      await expect(slot).toHaveAttribute("data-state", "failed");
      await expect(slot.getByRole("alert")).toHaveText("Couldn't upload.");
      await expect(
        slot.getByRole("button", { name: "Try again" }),
      ).toBeVisible();
      await expect(
        slot.getByRole("button", { name: "Remove notes.txt" }),
      ).toBeVisible();
      await expect(slot).toHaveCount(1);
      await expect(listUpload).toHaveCount(0);
    }
    await expect(send).toBeDisabled();
    await page.screenshot({ path: info.outputPath("failed-1424.png") });

    await bodyUpload.getByRole("button", { name: "Try again" }).click();
    await expect(listUpload).toHaveCount(0);
    await expect(bodyUpload).toHaveCount(0);
    await expect(
      field.getByRole("button", { name: "Download notes.txt" }),
    ).toBeVisible();
    await expect(send).toBeEnabled();
    await page.screenshot({ path: info.outputPath("ready-1424.png") });

    // Posted card keeps normal AttachmentRow rendering without composer-upload.
    await send.click();
    const postedRow = page
      .locator('[data-slot="thread-row"]')
      .filter({ hasText: "notes.txt" });
    await expect(
      postedRow.getByRole("button", { name: "Download notes.txt" }),
    ).toBeVisible();
    await expect(
      postedRow.locator('[data-slot="composer-upload"]'),
    ).toHaveCount(0);

    // 3. Paste upload -> cancel from BODY slot x -> the sole upload disappears.
    mode = "hold-paste";
    await pasteFile(field, "pasted.txt", "pasted body content");
    {
      const slot = bodyUpload;
      await expect(slot).toHaveAttribute("data-state", "uploading");
      await expect(slot).toContainText("pasted.txt");
      await expect(slot).toHaveCount(1);
      await expect(listUpload).toHaveCount(0);
    }
    await bodyUpload
      .getByRole("button", { name: "Cancel uploading pasted.txt" })
      .click();
    await expect(listUpload).toHaveCount(0);
    await expect(bodyUpload).toHaveCount(0);
    await expect(field).not.toContainText("pasted.txt");
    holdPaste.resolve();

    // 4. Drop upload -> fail -> remove from BODY slot x -> the sole upload disappears.
    mode = "fail-next";
    files = await dragged("cancel-from-list.txt", "temporary");
    await row.dispatchEvent("drop", { dataTransfer: files });
    {
      const slot = bodyUpload;
      await expect(slot).toHaveAttribute("data-state", "failed");
      await expect(slot).toContainText("cancel-from-list.txt");
      await expect(slot).toHaveCount(1);
      await expect(listUpload).toHaveCount(0);
    }
    await bodyUpload
      .getByRole("button", { name: "Remove cancel-from-list.txt" })
      .click();
    await expect(listUpload).toHaveCount(0);
    await expect(bodyUpload).toHaveCount(0);
    await expect(field).not.toContainText("cancel-from-list.txt");

    // Access can disappear without expiring. The server hides both outcomes
    // behind not_found. A fresh upload must stay unavailable, never expired.
    await field.fill("Still mine");
    await pasteFile(field, "restricted.txt", "no longer visible", false);
    await expect(
      field.getByRole("button", { name: "Download restricted.txt" }),
    ).toBeVisible();
    const member = (await invoke(b.request, accountCommands.getSession, {}))
      .member;
    const sql = await fixtureDatabase(workspaceDataDir);
    try {
      const changed = await sql`update work_system_internal.thread_attachments
        set uploader_id = ${member.id} where name='restricted.txt' and thread_id is null returning id`;
      expect(changed).toHaveLength(1);
      await page.reload();
      await expect(field).toContainText("You don't have access to this file.");
      await expect(field).not.toContainText("This upload expired.");
      await expect(send).toBeDisabled();
      await page.screenshot({
        path: info.outputPath("access-unavailable.png"),
      });
      await page
        .locator('[data-slot="composer-notice"]')
        .getByRole("button", { name: "Remove" })
        .click();
      await expect(field).toHaveText("Still mine");
      await expect(send).toBeEnabled();
      // 5. Saved draft with expired attachment -> only the body slot shows This upload expired. + x.
      // Age a real upload in both the isolated server and the draft, since a
      // random inaccessible ID is not proof of expiry.
      await field.fill("Read this first");
      await field.press("End");
      await pasteFile(field, "gone.txt", "expired original", false);
      await expect(
        field.getByRole("button", { name: "Download gone.txt" }),
      ).toBeVisible();
      const [gone] = await sql`update work_system_internal.thread_attachments
        set created_at = now() - interval '8 days'
        where name = 'gone.txt' and thread_id is null returning id`;
      await page.evaluate(
        ({ channelId, id }) => {
          const key = Object.keys(localStorage).find((name) =>
            name.startsWith("work-system:shell:v1:"),
          );
          if (!key) throw Error("Missing workspace draft");
          const shell = JSON.parse(localStorage.getItem(key) ?? "{}");
          const uploads = Object.keys(shell.conversationDrafts).find(
            (name) => name.endsWith(":uploads") && name.includes(channelId),
          );
          if (!uploads || !JSON.parse(shell.conversationDrafts[uploads])[id])
            throw Error("Missing draft upload");
          shell.conversationDrafts[uploads] = JSON.stringify({
            [id]: Date.now() - 8 * 86400000,
          });
          localStorage.setItem(key, JSON.stringify(shell));
        },
        { channelId: channel.id, id: gone.id },
      );
    } finally {
      await sql.end();
    }
    await page.reload();
    const listExpired = page.locator(
      '[data-slot="composer-upload-list"] [data-slot="composer-upload"][data-state="expired"]',
    );
    const bodyExpired = field.locator(
      '[data-slot="composer-upload"][data-state="expired"]',
    );
    {
      const slot = bodyExpired;
      await expect(slot).toContainText("gone.txt");
      await expect(slot).toContainText("This upload expired.");
      await expect(
        slot.getByRole("button", { name: "Remove gone.txt" }),
      ).toBeVisible();
      await expect(slot).toHaveCount(1);
      await expect(listExpired).toHaveCount(0);
    }
    await expect(field).not.toContainText(
      "You don't have access to this file.",
    );
    await expect(send).toBeDisabled();

    for (const width of [1424, 710]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: info.outputPath(`expired-${width}.png`) });
    }
    await page.setViewportSize({ width: 480, height: 900 });
    await page.screenshot({ path: info.outputPath("expired-480.png") });
    await page.setViewportSize({ width: 710, height: 900 });
    files = await dragged("notes.txt", "notes for the team");
    await row.dispatchEvent("dragenter", { dataTransfer: files });
    await expect(overlay).toBeVisible();
    await page.screenshot({ path: info.outputPath("drop-overlay-710.png") });
    await row.dispatchEvent("dragleave", { dataTransfer: files });
    await expect(overlay).toHaveCount(0);

    // Remove expired attachment from BODY slot -> the upload clears and post sends cleanly.
    await bodyExpired.getByRole("button", { name: "Remove gone.txt" }).click();
    await expect(listExpired).toHaveCount(0);
    await expect(bodyExpired).toHaveCount(0);
    await expect(field).toHaveText("Read this first");
    await expect(send).toBeEnabled();
    await send.click();
    await expect(
      page.locator('[data-slot="thread-row"]').filter({
        hasText: "Read this first",
      }),
    ).toBeVisible();
  } finally {
    await a.close();
    await b.close();
  }
});

// 01 I-18, P-273: edit message, reply composer (floating tab & Drawer), and Table comments Drawer
// show controls only inside the body attachment slot.
test("body upload states work identically in edit dialog, floating/drawer replies, and table comments", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  const sql = await fixtureDatabase(workspaceDataDir);
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const { workspace } = await invoke(
      a.request,
      accountCommands.getSession,
      {},
    );
    await sql`create schema sales`;
    await sql`create table sales.orders (id integer primary key, label text)`;
    await sql`insert into sales.orders values (1, 'Northwind')`;
    await invoke(a.request, rdbCommands.refreshStructure, {
      rdbId: workspace.id,
    });

    const channel = await invoke(a.request, c.createChannel, {
      name: "surfaces",
    });
    const root = await invoke(a.request, c.createThread, {
      body: "Root thread for upload surfaces",
      channelId: channel.id,
    });

    const page = await a.newPage();
    await page.setViewportSize({ width: 1424, height: 900 });

    let failOnce = false;
    await page.route("**/api/commands/attachment.upload", async (route) => {
      if (failOnce) {
        failOnce = false;
        await route.abort();
        return;
      }
      await route.continue();
    });

    // 1. Edit row (01 I-16)
    await page.goto(`/#/channel/${channel.id}`);
    const rootRow = page
      .locator('[data-slot="thread-row"]')
      .filter({ hasText: "Root thread for upload" });
    await expect(rootRow).toBeVisible();
    await rootRow.click({ button: "right" });
    await page.getByRole("menuitem", { name: /^Edit\b/ }).click();
    const editRow = rootRow.locator('[data-slot="thread-edit"]');
    const editField = editRow.getByRole("textbox", { name: "Edit message" });
    await expect(editField).toBeVisible();

    failOnce = true;
    await editField.click();
    await editField.press("End");
    await editField.pressSequentially(" ");
    await pasteFile(editField, "edit-note.txt", "edited attachment", false);
    const editList = editRow.locator(
      '[data-slot="composer-upload-list"] [data-slot="composer-upload"]',
    );
    const editBody = editField.locator('[data-slot="composer-upload"]');
    {
      const slot = editBody;
      await expect(slot).toHaveAttribute("data-state", "failed");
      await expect(slot.getByRole("alert")).toHaveText("Couldn't upload.");
      await expect(slot).toHaveCount(1);
      await expect(editList).toHaveCount(0);
    }
    await expect(editRow.getByRole("button", { name: "Save" })).toBeDisabled();
    await page.screenshot({ path: info.outputPath("edit-failed-1424.png") });

    await editBody.getByRole("button", { name: "Try again" }).click();
    await expect(editList).toHaveCount(0);
    await expect(editBody).toHaveCount(0);
    await expect(
      editField.getByRole("button", { name: "Download edit-note.txt" }),
    ).toBeVisible();
    const saveButton = editRow.getByRole("button", { name: "Save" });
    await expect(saveButton).toBeEnabled();
    await saveButton.click();
    await expect(editRow).toHaveCount(0);
    await expect(
      rootRow.getByRole("button", { name: "Download edit-note.txt" }),
    ).toBeVisible();

    // 2. Reply composer in Floating tab
    await page
      .getByRole("toolbar", { name: "Floating tabs" })
      .getByRole("button", { name: "New floating tab" })
      .click();
    await page.evaluate((h) => location.assign(h), `#/thread/${root.id}`);
    const floating = page.locator('[data-slot="floating-tab-dialog"]:visible');
    await expect(floating).toHaveCount(1);
    const floatField = floating.getByRole("textbox", { name: /Reply/ });
    await expect(floatField).toBeVisible();

    failOnce = true;
    await pasteFile(floatField, "float-reply.txt", "floating reply file");
    const floatList = floating.locator(
      '[data-slot="composer-upload-list"] [data-slot="composer-upload"]',
    );
    const floatBody = floatField.locator('[data-slot="composer-upload"]');
    {
      const slot = floatBody;
      await expect(slot).toHaveAttribute("data-state", "failed");
      await expect(slot.getByRole("alert")).toHaveText("Couldn't upload.");
      await expect(slot).toHaveCount(1);
      await expect(floatList).toHaveCount(0);
    }
    await page.screenshot({
      path: info.outputPath("floating-reply-failed-1424.png"),
    });
    await floatBody
      .getByRole("button", { name: "Remove float-reply.txt" })
      .click();
    await expect(floatList).toHaveCount(0);
    await expect(floatBody).toHaveCount(0);

    // 3. Reply composer in Drawer
    await floating.getByRole("button", { name: "Minimize" }).click();
    await expect(floating).toHaveCount(0);
    const floatTab = page
      .getByRole("toolbar", { name: "Floating tabs" })
      .locator(".ws-tab")
      .last()
      .getByRole("button")
      .first();
    await dragTo(
      page,
      floatTab,
      page.locator(".ws-pane:visible").first(),
      0.995,
    );
    const drawer = page.locator('[data-slot="drawer-tab"]:visible');
    await expect(drawer).toHaveCount(1);
    const drawerField = drawer.getByRole("textbox", { name: /Reply/ });
    await expect(drawerField).toBeVisible();

    failOnce = true;
    await pasteFile(drawerField, "drawer-reply.txt", "drawer reply file");
    const drawerList = drawer.locator(
      '[data-slot="composer-upload-list"] [data-slot="composer-upload"]',
    );
    const drawerBody = drawerField.locator('[data-slot="composer-upload"]');
    {
      const slot = drawerBody;
      await expect(slot).toHaveAttribute("data-state", "failed");
      await expect(slot.getByRole("alert")).toHaveText("Couldn't upload.");
      await expect(slot).toHaveCount(1);
      await expect(drawerList).toHaveCount(0);
    }
    await page.screenshot({
      path: info.outputPath("drawer-reply-failed-1424.png"),
    });
    await drawerBody.getByRole("button", { name: "Try again" }).click();
    await expect(drawerList).toHaveCount(0);
    await expect(drawerBody).toHaveCount(0);
    await expect(
      drawerField.getByRole("button", { name: "Download drawer-reply.txt" }),
    ).toBeVisible();

    // 4. Table comments Drawer (ReplyEditor)
    await drawer.getByRole("button", { name: "Close" }).click();
    await expect(drawer).toHaveCount(0);
    await page.goto("/data/workspace/schemas/sales/tables/orders");
    await page.getByRole("button", { name: "Comments", exact: true }).click();
    const tableDrawer = page.locator('[data-slot="drawer-tab"]:visible');
    await expect(tableDrawer).toHaveCount(1);
    const tableField = tableDrawer.getByRole("textbox", {
      name: /Comment|Message/,
    });
    await expect(tableField).toBeVisible();

    failOnce = true;
    await pasteFile(tableField, "table-note.txt", "table comment file");
    const tableList = tableDrawer.locator(
      '[data-slot="composer-upload-list"] [data-slot="composer-upload"]',
    );
    const tableBody = tableField.locator('[data-slot="composer-upload"]');
    {
      const slot = tableBody;
      await expect(slot).toHaveAttribute("data-state", "failed");
      await expect(slot.getByRole("alert")).toHaveText("Couldn't upload.");
      await expect(slot).toHaveCount(1);
      await expect(tableList).toHaveCount(0);
    }
    await page.screenshot({
      path: info.outputPath("table-comments-drawer-failed-1424.png"),
    });
    await page.setViewportSize({ width: 710, height: 900 });
    await page.screenshot({
      path: info.outputPath("table-comments-drawer-failed-710.png"),
    });
    await page.setViewportSize({ width: 1424, height: 900 });
    await tableBody.getByRole("button", { name: "Try again" }).click();
    await expect(tableList).toHaveCount(0);
    await expect(tableBody).toHaveCount(0);
    await expect(
      tableField.getByRole("button", { name: "Download table-note.txt" }),
    ).toBeVisible();
  } finally {
    await a.close();
    await b.close();
  }
});
