import { expect, type Locator, type Page } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

// 화면의 멘션 목록 (01 I-08): the list opens in a popup over the caret in every
// composer, leaves the composer where it was, and closes with Esc or a click
// outside. There is no Close button.
test("the mention list opens over the caret in every composer", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
  });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  const receipt: Record<string, unknown> = {};
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const channel = await invoke(owner.request, c.createChannel, {
      name: "Popup",
    });
    await invoke(peer.request, c.joinChannel, { channelId: channel.id });
    await invoke(owner.request, c.createThread, {
      channelId: channel.id,
      body: "Root post for replies",
    });
    const page = await owner.newPage();
    await page.goto("/#/channel/" + channel.id);
    const menu = page.getByRole("listbox", { name: "Mention someone" });

    // Opens the list in the editor and checks it sits above the caret.
    // With nearRightEdge the caret first moves close to the editor's right
    // end, where the list has to shift left by only the overflow.
    const openOver = async (
      editor: Locator,
      name: string,
      nearRightEdge = false,
    ) => {
      await editor.click();
      // Frames of the same channel share one draft, so start from an empty one.
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
      if (nearRightEdge) await moveCaretNearRightEdge(page, editor);
      const before = await editor.boundingBox();
      const closeButtons = page.getByRole("button", {
        name: "Close",
        exact: true,
      });
      const closeCount = await closeButtons.count();
      await page.keyboard.type("@In");
      await expect(menu).toBeVisible();
      await expect(menu.getByRole("option", { name: /Invited/ })).toBeVisible();
      const caret = await editor.evaluate(() => {
        const rect = document.getSelection()?.getRangeAt(0).getClientRects()[0];
        return rect ? { top: rect.top, left: rect.left } : null;
      });
      const box = await menu.boundingBox();
      const after = await editor.boundingBox();
      const viewport = page.viewportSize();
      if (!caret || !box || !before || !after || !viewport)
        throw Error("Expected the caret, the list and the editor");
      expect(box.y + box.height).toBeLessThanOrEqual(caret.top);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      // The list starts at the caret and shifts left only as far as the
      // viewport needs. Flipping to the end would move it a full width away.
      // The anchor is read when the draft changes, a few pixels from the
      // caret measured here after typing.
      expect(box.x).toBeLessThanOrEqual(caret.left + 8);
      expect(box.x).toBeGreaterThanOrEqual(
        Math.min(caret.left, viewport.width - box.width) - 16,
      );
      // The list no longer opens as a band that pushes the composer up, and
      // it adds no Close button.
      expect(after.y).toBe(before.y);
      await expect(closeButtons).toHaveCount(closeCount);
      receipt[name] = { caret, list: box, viewport };
      await page.screenshot({
        path: info.outputPath(name + ".png"),
        animations: "disabled",
      });
    };
    const clear = async () => {
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
    };
    const mainEditor = () =>
      page
        .locator(".ws-pane:visible")
        .first()
        .locator('[data-slot="composer"] [contenteditable="true"]')
        .last();

    for (const width of [1424, 784, 710]) {
      await page.setViewportSize({ width, height: 900 });
      await openOver(mainEditor(), "channel-" + width);
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await clear();
    }
    for (const width of [784, 710]) {
      await page.setViewportSize({ width, height: 900 });
      await openOver(mainEditor(), "channel-" + width + "-right-edge", true);
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await clear();
    }
    await page.setViewportSize({ width: 1424, height: 900 });

    // Arrow keys and Enter still choose, and the mention lands at the caret.
    await openOver(mainEditor(), "channel-select");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await expect(menu).toHaveCount(0);
    await expect(
      mainEditor().locator("span.work-markdown-mention[data-member-mention]"),
    ).toHaveCount(1);
    await page.screenshot({
      path: info.outputPath("channel-selected.png"),
      animations: "disabled",
    });
    await clear();

    // A click outside the composer closes it, and the @ button opens it again.
    await openOver(mainEditor(), "channel-outside");
    await page.mouse.click(700, 60);
    await expect(menu).toHaveCount(0);
    await page.screenshot({
      path: info.outputPath("channel-closed.png"),
      animations: "disabled",
    });
    await mainEditor().click();
    await clear();
    await page
      .locator(".ws-pane:visible")
      .first()
      .locator('[data-slot="composer"]')
      .last()
      .getByRole("button", { name: "Mention", exact: true })
      .click();
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);

    // The reply composer.
    await page.locator("[data-thread-link]").first().click();
    const reply = page.getByRole("textbox", { name: "Reply...", exact: true });
    await expect(reply).toBeVisible();
    await openOver(reply, "reply");
    await page.keyboard.press("Escape");
    await clear();

    // A floating tab.
    await page
      .getByRole("toolbar", { name: "Floating tabs" })
      .getByRole("button", { name: "New floating tab" })
      .click();
    await page.evaluate((h) => location.assign(h), "#/channel/" + channel.id);
    const dialog = page.locator('[data-slot="floating-tab-dialog"]:visible');
    await expect(dialog).toHaveCount(1);
    await openOver(
      dialog.locator('[data-slot="composer"] [contenteditable="true"]').last(),
      "floating",
    );
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await clear();

    // The same tab as a Drawer.
    await dialog.getByRole("button", { name: "Minimize" }).click();
    await expect(dialog).toHaveCount(0);
    const tab = page
      .getByRole("toolbar", { name: "Floating tabs" })
      .locator(".ws-tab")
      .last()
      .getByRole("button")
      .first();
    const pane = page.locator(".ws-pane:visible").first();
    await dragTo(page, tab, pane, 0.995);
    const drawer = page.locator('[data-slot="drawer-tab"]:visible');
    await expect(drawer).toHaveCount(1);
    await page.waitForTimeout(400);
    await openOver(
      drawer.locator('[data-slot="composer"] [contenteditable="true"]').last(),
      "drawer",
    );
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  } finally {
    await test.info().attach("receipt.json", {
      body: JSON.stringify(receipt, null, 2),
      contentType: "application/json",
    });
    await owner.close();
    await peer.close();
  }
});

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

// Types words until the caret is within 120px of the editor's right end, on
// the first line, so the list cannot start at the caret without overflowing.
async function moveCaretNearRightEdge(page: Page, editor: Locator) {
  const box = await editor.boundingBox();
  if (!box) throw Error("Expected a visible editor");
  for (let words = 0; words < 80; words++) {
    await page.keyboard.type("word ");
    const left = await editor.evaluate(
      () =>
        document.getSelection()?.getRangeAt(0).getClientRects()[0]?.left ?? 0,
    );
    if (left > box.x + box.width - 120) return;
  }
  throw Error("Expected the caret to reach the editor's right end");
}
