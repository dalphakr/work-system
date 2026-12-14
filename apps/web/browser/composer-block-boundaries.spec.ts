import {
  expect,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

const table =
  "| 구역 | 도시 |\n| :--- | ---: |\n| 하나 | 서울 |\n| 둘 | 제주 |";
const long =
  "> [!tip]+ 한글 제목\n" +
  Array.from(
    { length: 17 },
    (_, i) => "> 긴 글의 문장과 줄 끝을 유지합니다. 콜아웃 본문 " + i,
  ).join("\n");
async function waitForMenuFocus(page: Page) {
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect
    .poll(() =>
      menu.evaluate((node) => node.contains(node.ownerDocument.activeElement)),
    )
    .toBe(true);
}
async function paste(editor: Locator, raw: string) {
  await editor.evaluate((el, source) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", source);
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, raw);
}
async function shot(page: Page, info: TestInfo, name: string) {
  await page.screenshot({
    path: info.outputPath(name + ".png"),
    animations: "disabled",
  });
}
async function checkMenu(
  page: Page,
  info: TestInfo,
  menu: Locator,
  id: string,
) {
  await expect(menu).toBeVisible();
  await shot(page, info, id);
  const dims = await menu.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return {
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
      width: innerWidth,
      height: innerHeight,
      actualDark: document.documentElement.classList.contains("dark"),
      contrast: matchMedia("(prefers-contrast: more)").matches,
      scroll: el.scrollHeight > el.clientHeight,
    };
  });
  console.log(id, dims);
  expect.soft(dims.left).toBeGreaterThanOrEqual(-1);
  expect.soft(dims.top).toBeGreaterThanOrEqual(-1);
  expect.soft(dims.right).toBeLessThanOrEqual(dims.width + 1);
  expect.soft(dims.bottom).toBeLessThanOrEqual(dims.height + 1);
}
async function dragIntoDrawer(page: Page, dialog: Locator) {
  await dialog.getByRole("button", { name: "Minimize" }).click();
  await expect(dialog).toHaveCount(0);
  const tab = page
    .getByRole("toolbar", { name: "Floating tabs" })
    .locator(".ws-tab")
    .last()
    .getByRole("button")
    .first();
  const start = await tab.boundingBox(),
    target = await page.locator(".ws-pane:visible").first().boundingBox();
  if (!start || !target) throw Error("Missing tab or drop zone");
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    target.x + target.width * 0.995,
    target.y + target.height / 2,
    { steps: 18 },
  );
  await page.mouse.up();
}
for (const [surface, width] of [
  ["reply", 480],
  ["floating", 710],
  ["drawer", 1424],
] as const) {
  test(
    "block actions preserve the editing position next to a table in " + surface,
    async ({ browser, workspaceURL, modelProvider }, info) => {
      const a = await browser.newContext({ baseURL: workspaceURL });
      const b = await browser.newContext({
        baseURL: workspaceURL,
        viewport: { width, height: 780 },
        contrast: surface === "floating" ? "more" : "no-preference",
      });
      try {
        await setupAccounts(a.request, b.request, modelProvider);
        const channel = await invoke(a.request, c.createChannel, {
          name: "edges-" + surface,
        });
        await invoke(b.request, c.joinChannel, { channelId: channel.id });
        const root = await invoke(a.request, c.createThread, {
          channelId: channel.id,
          body: "뒤로 가도 남길 원글",
        });
        const page = await b.newPage();
        await page.goto("/#/channel/" + channel.id);
        await expect(
          page.getByText("뒤로 가도 남길 원글", { exact: true }),
        ).toBeVisible();
        let panel = page.locator(
          '[data-conversation-thread="' + root.id + '"]:visible',
        );
        if (surface === "reply") {
          await page
            .getByRole("button", { name: "Reply", exact: true })
            .click();
        } else {
          await page
            .getByRole("toolbar", { name: "Floating tabs" })
            .getByRole("button", { name: "New floating tab" })
            .click();
          await page.evaluate((h) => location.assign(h), "#/thread/" + root.id);
          panel = page.locator('[data-slot="floating-tab-dialog"]:visible');
          await expect(
            panel
              .locator("[data-conversation-thread]")
              .getByText("뒤로 가도 남길 원글", { exact: true }),
          ).toBeVisible();
          if (surface === "drawer") {
            await dragIntoDrawer(page, panel);
            panel = page.locator('[data-slot="drawer-tab"]:visible');
          }
        }
        const editor = panel.locator(
          '[data-slot="composer"] .ProseMirror[contenteditable=true]',
        );
        await editor.click();
        const first = surface === "drawer";
        await paste(
          editor,
          first ? long + "\n\n" + table : table + "\n\n" + long,
        );
        const title = editor.locator("[data-callout-title]");
        const grid = editor.locator("table");
        await expect(title).toHaveText("한글 제목");
        const originalTable = await grid.innerText();
        const originalText = await editor.textContent();
        const grip = panel.getByRole("button", { name: "Block menu" });
        const icon = editor.getByRole("button", {
          name: "Change callout icon",
        });
        await title.click();
        await page.keyboard.press("End");
        await page.keyboard.press("ArrowLeft");
        const caret = () =>
          editor.evaluate((el) => {
            const s = el.ownerDocument.getSelection();
            return s?.anchorNode && el.contains(s.anchorNode)
              ? [s.anchorNode.textContent, s.anchorOffset]
              : null;
          });
        const original = await caret();
        expect(original).not.toBeNull();
        await icon.click();
        const radios = page.getByRole("menuitemradio");
        await expect(radios).toHaveCount(13);
        await checkMenu(page, info, page.getByRole("menu"), surface + "-icon");
        await page.keyboard.press("Escape");
        await expect(page.getByRole("menu")).toHaveCount(0);
        await expect
          .soft(editor, "Esc from icon")
          .toBeFocused({ timeout: 900 });
        expect.soft(await caret()).toEqual(original);
        expect.soft(await editor.textContent()).toBe(originalText);
        await title.hover();
        await grip.click();
        const actions = page.getByRole("menu", { name: "Block actions" });
        await checkMenu(page, info, actions, surface + "-grip");
        await page.keyboard.press("Escape");
        await expect(actions).toHaveCount(0);
        await expect
          .soft(editor, "Esc from grip")
          .toBeFocused({ timeout: 900 });
        expect.soft(await caret()).toEqual(original);
        expect.soft(await editor.textContent()).toBe(originalText);
        await icon.click();
        await expect(radios).toHaveCount(13);
        await expect(radios.last()).toHaveAccessibleName("Quote");
        await waitForMenuFocus(page);
        await page.keyboard.press("End");
        await expect(radios.last()).toBeFocused();
        await page.keyboard.press("Enter");
        const callout = editor.locator(".work-callout-editor");
        await expect(callout).toHaveAttribute("data-callout", "quote");
        await expect.soft(editor, "Changed icon").toBeFocused({ timeout: 900 });
        await title.hover();
        await grip.click();
        const sub = page.getByRole("menuitem", { name: "Change icon" });
        await sub.hover();
        await expect(radios).toHaveCount(13);
        await checkMenu(
          page,
          info,
          radios.last().locator("xpath=ancestor::*[@role='menu'][1]"),
          surface + "-submenu",
        );
        await radios.first().click();
        await expect(callout).toHaveAttribute("data-callout", "note");
        expect(await grid.innerText()).toBe(originalTable);
        await title.hover();
        await grip.click();
        await page
          .getByRole("menuitem", { name: "Delete", exact: true })
          .click();
        await expect(editor).toBeFocused();
        await expect(title).toHaveCount(0);
        expect(await grid.innerText()).toBe(originalTable);
        await page.keyboard.press("ControlOrMeta+z");
        await expect(title).toHaveText("한글 제목");
        expect(await grid.innerText()).toBe(originalTable);
        await shot(page, info, surface + "-undo");
        expect(
          (await invoke(a.request, c.listReplies, { threadId: root.id }))
            .threads,
        ).toHaveLength(0);
      } finally {
        await b.close();
        await a.close();
      }
    },
  );
}

test("the last block can be deleted and typing after it undoes separately", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const a = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 480, height: 750 },
  });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const channel = await invoke(a.request, c.createChannel, {
      name: "last-callout",
    });
    const page = await a.newPage();
    await page.goto("/#/channel/" + channel.id);
    const editor = page.locator(
      '[data-slot="composer"] .ProseMirror[contenteditable=true]',
    );
    await editor.click();
    await paste(editor, "> [!note] 마지막\n> 보존할 문장");
    const title = editor.locator("[data-callout-title]");
    await title.hover();
    await page.getByRole("button", { name: "Block menu" }).click();
    await expect(
      page.getByRole("menuitem", { name: "Delete", exact: true }),
    ).toBeVisible();
    await waitForMenuFocus(page);
    await page.keyboard.press("End");
    await expect(
      page.getByRole("menuitem", { name: "Delete", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(title).toHaveCount(0);
    await expect(editor).toBeFocused();
    await page.keyboard.insertText("새 문장");
    await expect(editor).toHaveText("새 문장");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor).toHaveText("");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(title).toHaveText("마지막");
    await expect(editor).toContainText("보존할 문장");
    await shot(page, info, "last-undo");
  } finally {
    await b.close();
    await a.close();
  }
});

test("archived callouts remain readable with no editor actions", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 710, height: 780 },
  });
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const channel = await invoke(a.request, c.createChannel, {
      name: "no-editing",
    });
    await invoke(b.request, c.joinChannel, { channelId: channel.id });
    await invoke(a.request, c.createThread, {
      channelId: channel.id,
      body: "> [!tip] 고정 글\n> 공개 본문",
    });
    await invoke(a.request, c.archiveChannel, { channelId: channel.id });
    const page = await b.newPage();
    await page.goto("/#/channel/" + channel.id);
    await expect(page.getByText("This channel is archived.")).toBeVisible();
    await page.getByText("공개 본문", { exact: true }).hover();
    await expect(page.locator("[contenteditable=true]")).toHaveCount(0);
    await expect(
      page.getByRole("button", {
        name: /^(Block menu|Change callout icon|Add block)$/,
      }),
    ).toHaveCount(0);
    await shot(page, info, "archived");
  } finally {
    await b.close();
    await a.close();
  }
});
