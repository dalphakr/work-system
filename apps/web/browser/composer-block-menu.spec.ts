import { expect, type Locator, type Page } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

async function paste(editor: Locator, value: string) {
  await editor.evaluate((element, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData,
      }),
    );
  }, value);
}

async function openBlock(page: Page, block: Locator) {
  await block.hover();
  const grip = page.getByRole("button", { name: "Block menu" });
  for (const name of ["Add block", "Block menu"]) {
    const button = page.getByRole("button", { name, exact: true });
    await expect(button).toHaveAttribute("title", name);
    await expect(button).toHaveCSS("width", "24px");
    await expect(button).toHaveCSS("height", "24px");
  }
  await grip.click();
  const menu = page.getByRole("menu", { name: "Block actions" });
  await expect(menu).toBeVisible();
  await expect(
    menu.getByRole("menuitem", { name: /select block/i }),
  ).toHaveCount(0);
  await expect
    .poll(() =>
      block.evaluate((el) => !!el.closest(".ProseMirror-selectednode")),
    )
    .toBe(true);
}

test("a block handle opens on click, not on drag, and deletes just its block", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const channel = await invoke(a.request, c.createChannel, {
      name: "block-menu",
    });
    const page = await a.newPage();
    await page.goto(`/#/channel/${channel.id}`);
    const editor = page.locator(
      '[data-slot="composer"] .ProseMirror[contenteditable="true"]',
    );
    await editor.click();
    await paste(editor, "앞\n\n> [!tip]+ 제목\n> **내용**\n\n뒤");
    const title = editor.locator("[data-callout-title]");
    const callout = editor.locator(".work-callout-editor");
    const change = editor.getByRole("button", { name: "Change callout icon" });
    await expect(title).toHaveText("제목");
    await change.click();
    const warning = page.getByRole("menuitemradio", { name: "Warning" });
    await expect(warning).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(callout).toHaveAttribute("data-callout", "tip");
    await change.click();
    await warning.click();
    await expect(callout).toHaveAttribute("data-callout", "warning");
    await expect(
      editor.getByRole("button", { name: "Collapse warning" }),
    ).toHaveAttribute("aria-expanded", "true");
    await openBlock(page, title);
    await page.screenshot({
      path: info.outputPath("block-menu.png"),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(title).toHaveText("제목");
    await openBlock(page, title);
    await page.getByRole("menuitem", { name: "Duplicate" }).click();
    await expect(editor).toBeFocused();
    await expect(title).toHaveText(["제목", "제목"]);
    await openBlock(page, title.last());
    await expect(editor.locator(".ProseMirror-selectednode")).toHaveCount(1);
    await expect(title).toHaveCount(2);
    // Toggling the grip closes the popup and keeps the selected block.
    await page.getByRole("button", { name: "Block menu" }).click();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(editor).toBeFocused();
    await page.keyboard.press("Backspace");
    await expect(title).toHaveCount(1);
    await expect(editor.locator("strong")).toHaveText("내용");
    await openBlock(page, title);
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await expect(editor).toBeFocused();
    await expect(title).toHaveCount(0);
    await expect(editor.locator(":scope > p")).toHaveText(["앞", "뒤"]);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor.locator("strong")).toHaveText("내용");
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect(title).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(title).toHaveText("제목");
    await openBlock(page, title);
    await page.getByRole("menuitem", { name: "Remove callout" }).click();
    await expect(title).toHaveCount(0);
    await expect(editor.locator(":scope > p")).toHaveText([
      "앞",
      "제목",
      "내용",
      "뒤",
    ]);
    const paragraph = editor.getByText("내용", { exact: true });
    await paragraph.hover();
    const grip = page.getByRole("button", { name: "Block menu" });
    await grip.dragTo(editor.getByText("앞", { exact: true }), {
      targetPosition: { x: 3, y: 2 },
    });
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(editor.locator(":scope > p")).toHaveText([
      "내용",
      "앞",
      "제목",
      "뒤",
    ]);
    await openBlock(page, paragraph);
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await expect(editor).toBeFocused();
    await expect(paragraph).toHaveCount(0);
  } finally {
    await a.close();
    await b.close();
  }
});

test("nested callout icons and keyboard menu survive posting and reopening a reply", async ({
  browser,
  workspaceURL,
  modelProvider,
}) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const channel = await invoke(a.request, c.createChannel, {
      name: "callout-reply",
    });
    const root = await invoke(a.request, c.createThread, {
      channelId: channel.id,
      body: "Review",
    });
    const page = await a.newPage();
    await page.goto(`/#/thread/${root.id}`);
    const editor = page.locator(
      '[data-slot="composer"] .ProseMirror[contenteditable="true"]',
    );
    await editor.click();
    await paste(
      editor,
      "> [!tip] 제목\n> 첫줄\n>\n> > [!note] 안쪽\n> > 두번째",
    );
    const title = editor.getByText("안쪽", { exact: true });
    await title.click();
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    const grip = page.getByRole("button", { name: "Block menu" });
    await grip.focus();
    await grip.press("Enter");
    const selected = editor.locator(".ProseMirror-selectednode");
    await expect(selected).toHaveCount(1);
    await expect(selected).toContainText("안쪽");
    await expect(selected).not.toContainText("첫줄");
    await page.keyboard.press("Escape");
    await expect(editor).toBeFocused();
    await grip.focus();
    await grip.press("Enter");
    await expect(selected).not.toContainText("첫줄");
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await expect(editor).toBeFocused();
    await expect(title).toHaveCount(0);
    await expect(editor.getByText("첫줄", { exact: true })).toBeVisible();
    await page.keyboard.press("ControlOrMeta+z");
    await expect(title).toBeVisible();
    await editor
      .getByRole("button", { name: "Change callout icon" })
      .last()
      .click();
    await page.getByRole("menuitemradio", { name: "Bug" }).click();
    await expect(editor.locator('[data-callout="bug"]')).toHaveCount(1);
    await title.click();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect
      .poll(async () =>
        (
          await invoke(a.request, c.listReplies, { threadId: root.id })
        ).threads.map((t) => t.body),
      )
      .toEqual(["> [!tip] 제목\n> 첫줄\n>\n> > [!bug] 안쪽\n> > 두번째"]);
    await page.reload();
    await expect(
      page.locator('[data-callout="bug"]').getByText("안쪽", { exact: true }),
    ).toBeVisible();
  } finally {
    await a.close();
    await b.close();
  }
});

test("clicking and dragging a keyboard-revealed handle act on the focused callout", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const channel = await invoke(a.request, c.createChannel, {
      name: "keyboard-handle",
    });
    const root = await invoke(a.request, c.createThread, {
      channelId: channel.id,
      body: "Review",
    });
    const page = await a.newPage();
    await page.goto(`/#/thread/${root.id}`);
    const editor = page.locator(
      '[data-slot="composer"] .ProseMirror[contenteditable="true"]',
    );
    await editor.click();
    await paste(editor, "앞 문단\n\n> [!warning] 검토\n> 내용\n\n뒤 문단");
    const title = editor.locator("[data-callout-title]");
    const grip = page.getByRole("button", { name: "Block menu" });
    const menu = page.getByRole("menu", { name: "Block actions" });
    async function focusGrip(from: "icon" | "grip") {
      await title.click();
      // Leave the hover target before revealing the handle by keyboard.
      await page.mouse.move(0, 0);
      await page.keyboard.press("ControlOrMeta+ArrowLeft");
      await expect(grip).toHaveCSS("opacity", "0");
      // Repeated title clicks can select a word. Let the editor consume the
      // collapsed selection before moving focus out of the contenteditable.
      await expect(editor).toBeFocused();
      await expect
        .poll(() =>
          title.evaluate((element) => {
            const selection = element.ownerDocument.getSelection();
            return (
              selection?.isCollapsed && element.contains(selection.anchorNode)
            );
          }),
        )
        .toBe(true);
      await expect(
        page.getByRole("toolbar", {
          name: "Text formatting",
          includeHidden: true,
        }),
      ).toHaveCount(0);
      if (from === "icon") {
        const icon = editor.getByRole("button", {
          name: "Change callout icon",
        });
        await icon.focus();
        await expect(icon).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(
          page.getByRole("button", { name: "Add block" }),
        ).toBeFocused();
        await page.keyboard.press("Tab");
      } else {
        await grip.focus();
      }
      await expect(grip).toBeFocused();
      await expect(grip).toHaveCSS("opacity", "1");
    }
    async function clickGrip(from: "icon" | "grip") {
      await focusGrip(from);
      await grip.click();
      await expect(menu).toBeVisible();
      await expect(
        menu.getByRole("menuitem", { name: "Change icon" }),
      ).toBeVisible();
    }
    await clickGrip("icon");
    await page.screenshot({
      path: info.outputPath("keyboard-click.png"),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(editor).toBeFocused();
    await expect(title).toHaveText("검토");
    await clickGrip("grip");
    await menu.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await expect(editor).toBeFocused();
    await expect(title).toHaveCount(0);
    await expect(editor.locator(":scope > p")).toHaveText([
      "앞 문단",
      "뒤 문단",
    ]);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor.locator('[data-callout="warning"]')).toContainText(
      "내용",
    );
    await expect(title).toHaveText("검토");

    await focusGrip("icon");
    await grip.dragTo(editor.getByText("앞 문단", { exact: true }), {
      targetPosition: { x: 3, y: 2 },
    });
    await expect(menu).toHaveCount(0);
    const first = editor.locator(":scope > :first-child");
    await expect(first.locator("[data-callout-title]")).toHaveText("검토");
    await expect(first).toContainText("내용");
    await expect(title).toHaveCount(1);
    await expect(editor.locator(":scope > p")).toHaveText([
      "앞 문단",
      "뒤 문단",
    ]);
    await openBlock(page, title);
    await page.keyboard.press("Escape");
    await expect(editor).toBeFocused();
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor.locator(":scope > :first-child")).toHaveText("앞 문단");
    await expect(title).toHaveText("검토");
  } finally {
    await a.close();
    await b.close();
  }
});

test("private new post: cancelled drag, external drop, lost end, next drag and undo", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const channel = await invoke(a.request, c.createChannel, {
      name: "grip-cancel",
    });
    const page = await a.newPage();
    await page.goto("/#/channel/" + channel.id);
    const area = page.locator('[data-slot="composer"]:visible');
    const priv = area.getByRole("checkbox", { name: "Private", exact: true });
    const editor = area.locator('.ProseMirror[contenteditable="true"]');
    await priv.check();
    await editor.click();
    await paste(
      editor,
      "Before\n\n> [!warning] Review\n> Private draft\n\nAfter",
    );
    const title = editor.locator("[data-callout-title]");
    const allTitles = page.locator("[data-callout-title]");
    const grip = page.getByRole("button", { name: "Block menu" });
    const handle = grip.locator("..");
    const paras = editor.locator(":scope > p");
    await expect(title).toHaveText("Review");
    await expect(priv).toBeChecked();
    await page.getByRole("button", { name: "New tab", exact: true }).click();
    await expect(editor).toHaveCount(0);
    await page
      .locator(".ws-top [data-tab-item]")
      .first()
      .getByRole("button")
      .first()
      .click();
    await expect(priv).toBeChecked();
    await expect(title).toHaveText("Review");
    await expect(paras).toHaveText(["Before", "After"]);
    // The browser normally sends dragend. Dispatch the start separately
    // so we can also cover an interrupted drag without relying on OS input.
    async function start(x: number) {
      await title.hover({ position: { x, y: 5 } });
      await expect(grip).toHaveCSS("opacity", "1");
      const box = await title.boundingBox();
      if (!box) throw Error("title");
      const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
      await handle.dispatchEvent("dragstart", {
        clientX: box.x + 3,
        clientY: box.y + 5,
        dataTransfer,
      });
      await expect(handle).toHaveAttribute("data-dragging", "true");
      await expect(handle).toHaveCSS("pointer-events", "none");
      await expect(allTitles).toHaveCount(2);
      return dataTransfer;
    }
    const transfer = await start(10);
    await handle.dispatchEvent("dragend", { dataTransfer: transfer });
    await expect(allTitles).toHaveCount(1);
    await expect(handle).toHaveAttribute("data-dragging", "false");
    await paras.first().evaluate((el) => {
      const r = el.getBoundingClientRect();
      const dt = new DataTransfer();
      dt.setData("text/plain", "Fresh ");
      el.dispatchEvent(
        new DragEvent("drop", {
          clientX: r.left + 1,
          clientY: r.top + r.height / 2,
          dataTransfer: dt,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await expect(paras).toHaveText(["Fresh Before", "After"]);
    await expect(editor.locator(":scope > :nth-child(2)")).toContainText(
      "Private draft",
    );
    await expect(priv).toBeChecked();
    await page.screenshot({ path: info.outputPath("after-external.png") });
    // Move within this title, without hovering another node to reset the handle.
    await start(22);
    await page.keyboard.press("Escape");
    await expect(allTitles).toHaveCount(1);
    await expect(handle).toHaveAttribute("data-dragging", "false");
    await expect(paras).toHaveText(["Fresh Before", "After"]);
    await title.hover({ position: { x: 15, y: 5 } });
    await expect(grip).toHaveCSS("opacity", "1");
    await grip.click();
    await expect(
      page.getByRole("menu", { name: "Block actions" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(editor).toBeFocused();
    await title.hover({ position: { x: 24, y: 5 } });
    await grip.dragTo(paras.first(), { targetPosition: { x: 3, y: 2 } });
    await expect(editor.locator(":scope > :first-child")).toContainText(
      "Private draft",
    );
    await expect(allTitles).toHaveCount(1);
    await expect(priv).toBeChecked();
    await page.screenshot({ path: info.outputPath("after-move.png") });
    await paras.last().click();
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor.locator(":scope > :nth-child(2)")).toContainText(
      "Private draft",
    );
    await expect(paras).toHaveText(["Fresh Before", "After"]);
    await expect(allTitles).toHaveCount(1);
    await expect(priv).toBeChecked();
    await expect(editor.locator("[data-callout=warning]")).toHaveCount(1);
    await expect(title).toHaveText("Review");
    await page.screenshot({ path: info.outputPath("after-undo.png") });
  } finally {
    await a.close();
    await b.close();
  }
});
