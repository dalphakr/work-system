import {
  test as browserTest,
  expect,
  type Locator,
  type Page,
} from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

const composeSlot = '[data-slot="composer"]';
const contextSlot = '[data-slot="composer-context-area"]';
const feedSlot = '[data-slot="thread-list"]';
const replySlot = '[data-slot="thread-screen-body"]';

function measure(scope: Locator, scrollport: string) {
  return scope.evaluate(
    (frame, selectors) => {
      const element = frame.querySelector(selectors.scrollport);
      const composer = frame.querySelector(selectors.composer);
      const editor = composer?.querySelector('[data-slot="composer-editor"]');
      if (!element || !composer || !editor)
        throw Error("Expected the scrollport, composer and editor");
      const { top, bottom } = element.getBoundingClientRect();
      const visibleRows = Array.from(
        element.querySelectorAll('[data-slot="thread-row"]'),
      ).filter((row) => {
        const box = row.getBoundingClientRect();
        return box.bottom > top && box.top < bottom;
      });
      const row = visibleRows.at(-1);
      const box = (el: Element) => {
        const rect = el.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      };
      return {
        viewport: box(element),
        scrollTop: element.scrollTop,
        lastRow: row
          ? {
              id: row
                .closest("[data-thread-row-focus]")
                ?.getAttribute("data-thread-row-focus"),
              ...box(row),
            }
          : null,
        composer: box(composer),
        editor: box(editor),
      };
    },
    { scrollport, composer: composeSlot },
  );
}

async function expectOverlay(scope: Locator, width: number) {
  const overlay = scope.locator(contextSlot);
  await expect(overlay).toBeVisible();
  const context = await overlay.boundingBox();
  const composer = await scope.locator(composeSlot).boundingBox();
  if (!context || !composer) throw Error("Expected the composer overlay");
  expect(context.y + context.height).toBeCloseTo(composer.y, 1);
  expect(context.x).toBeCloseTo(composer.x, 1);
  expect(context.width).toBeCloseTo(composer.width, 1);
  expect(context.x).toBeGreaterThanOrEqual(0);
  expect(context.x + context.width).toBeLessThanOrEqual(width);
  await expect(overlay).not.toHaveCSS("box-shadow", "none");
}

async function blurComposer(scope: Locator) {
  await scope.evaluate((frame) => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && frame.contains(active)) active.blur();
  });
  await expect(scope.locator(contextSlot)).toBeHidden();
}

async function dragToDrawer(page: Page, tab: Locator) {
  const start = await tab.boundingBox();
  const pane = await page.locator(".ws-pane:visible").first().boundingBox();
  if (!start || !pane) throw Error("Expected a floating tab and drop target");
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(pane.x + pane.width * 0.995, pane.y + pane.height / 2, {
    steps: 18,
  });
  await page.mouse.up();
}

// 01 I-02, P-323: focus opens Context without moving the scrollport or editor.
test("Composer Context overlays the channel at the end and while reading earlier posts", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const writer = await browser.newContext({ baseURL: workspaceURL });
  const other = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(writer.request, other.request, modelProvider);
    const channel = await invoke(writer.request, c.createChannel, {
      name: "context-overlay",
    });
    for (let index = 1; index <= 18; index++)
      await invoke(writer.request, c.createThread, {
        body: `Context thread ${index}`,
        channelId: channel.id,
      });
    const page = await writer.newPage();
    await page.setViewportSize({ width: 1424, height: 900 });
    await page.goto(`/#/channel/${channel.id}`);
    const main = page.locator("body");
    const feed = page.locator(feedSlot);
    const overlay = page.locator(contextSlot);
    const editor = page.locator(`${composeSlot} [contenteditable="true"]`);
    await expect(
      feed.getByText("Context thread 18", { exact: true }),
    ).toBeInViewport();
    for (const width of [1424, 1014, 784]) {
      await page.setViewportSize({ width, height: 900 });
      await feed.evaluate((element, isEnd) => {
        element.scrollTop = isEnd ? 0 : -element.scrollHeight;
      }, width !== 1014);
      const before = await measure(main, feedSlot);
      expect(before.lastRow).not.toBeNull();
      if (width === 1014) expect(before.scrollTop).toBeLessThan(0);
      await page.screenshot({ path: info.outputPath(`blurred-${width}.png`) });

      await editor.click();
      await expect(overlay).toBeVisible();
      const focused = await measure(main, feedSlot);
      expect(focused).toEqual(before);
      await expectOverlay(main, width);
      await page.screenshot({ path: info.outputPath(`focused-${width}.png`) });
      await blurComposer(main);
      const blurred = await measure(main, feedSlot);
      expect(blurred).toEqual(before);
      await info.attach(`geometry-${width}`, {
        body: JSON.stringify({ before, focused, blurred }),
        contentType: "application/json",
      });
    }

    await editor.click();
    const ai = overlay.getByRole("tab", { name: "Write with AI", exact: true });
    await ai.click();
    await expect(ai).toHaveAttribute("aria-selected", "true");
    await blurComposer(main);
    await editor.click();
    await expect(ai).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Shift+Tab");
    await expect(ai).toBeFocused();
    await ai.press("ArrowLeft");
    const write = overlay.getByRole("tab", { name: "Write", exact: true });
    await expect(write).toBeFocused();
    await write.press("Enter");
    await expect(write).toHaveAttribute("aria-selected", "true");

    const empty = await measure(main, feedSlot);
    await editor.click();
    for (let line = 1; line <= 6; line++) {
      await page.keyboard.insertText(`Long draft line ${line}`);
      if (line < 6) await page.keyboard.press("Shift+Enter");
    }
    await expect(editor).toContainText("Long draft line 6");
    const draft = await measure(main, feedSlot);
    expect(draft.editor.height).toBeGreaterThan(empty.editor.height);
    expect(draft.viewport.height).toBeLessThan(empty.viewport.height);
    await expectOverlay(main, 784);
    await blurComposer(main);
    expect(await measure(main, feedSlot)).toEqual(draft);
    await editor.click();
    expect(await measure(main, feedSlot)).toEqual(draft);

    const root = await invoke(writer.request, c.createThread, {
      body: "Context detail",
      channelId: channel.id,
    });
    await invoke(writer.request, c.createThread, {
      body: "Context reply",
      channelId: channel.id,
      parentThreadId: root.id,
    });
    const floatingTabs = page.getByRole("toolbar", { name: "Floating tabs" });
    await page.setViewportSize({ width: 1424, height: 900 });
    await floatingTabs
      .getByRole("button", { name: "New floating tab" })
      .click();
    await page.evaluate((hash) => location.assign(hash), `#/thread/${root.id}`);
    const floating = page.locator('[data-slot="floating-tab-dialog"]:visible');
    const drawer = page.locator('[data-slot="drawer-tab"]:visible');
    for (const [label, scope] of [
      ["floating", floating],
      ["drawer", drawer],
    ] as const) {
      await expect(
        scope.getByText("Context reply", { exact: true }),
      ).toBeInViewport();
      await scope.evaluate(async (window) => {
        await Promise.allSettled(
          window.getAnimations().map((animation) => animation.finished),
        );
      });
      const before = await measure(scope, replySlot);
      await scope.getByRole("textbox", { name: "Reply..." }).click();
      await expectOverlay(scope, 1424);
      expect(await measure(scope, replySlot)).toEqual(before);
      await page.screenshot({ path: info.outputPath(`focused-${label}.png`) });
      await blurComposer(scope);
      expect(await measure(scope, replySlot)).toEqual(before);
      if (label === "floating") {
        await scope.getByRole("button", { name: "Minimize" }).click();
        await expect(scope).toBeHidden();
        await dragToDrawer(
          page,
          floatingTabs.locator(".ws-tab").last().getByRole("button").first(),
        );
      }
    }
  } finally {
    await Promise.all([writer.close(), other.close()]);
  }
});

browserTest(
  "Composer Context keeps the selected PR form in place through blur and refocus",
  async ({ browser }, info) => {
    await withMixedFixture(
      async ({ a, author, branch, origin, selectedPath }) => {
        const context = await browser.newContext({
          viewport: { width: 784, height: 900 },
        });
        try {
          const page = await openSession(
            context,
            origin,
            a.state.headers,
            author.discovery,
          );
          await page.goto(`${origin}/#/thread/${branch}`);
          const main = page.locator("body");
          const overlay = page.locator(contextSlot);
          const editor = page.locator(
            `${composeSlot} [contenteditable="true"]`,
          );
          await editor.click();
          await overlay.getByRole("tab", { name: "PR", exact: true }).click();
          const changedFile = page.getByRole("checkbox", {
            name: `Include ${selectedPath}`,
            exact: true,
          });
          await expect(changedFile).toBeChecked();
          const description = "Describe the selected changes";
          await editor.fill(description);
          await changedFile.uncheck();
          await expectOverlay(main, 784);
          const focused = await measure(main, replySlot);
          await blurComposer(main);
          await expect(changedFile).not.toBeChecked();
          await expect(editor).toHaveText(description);
          expect(await measure(main, replySlot)).toEqual(focused);
          await editor.click();
          await expectOverlay(main, 784);
          expect(await measure(main, replySlot)).toEqual(focused);
          await page.screenshot({ path: info.outputPath("pull-784.png") });
        } finally {
          await context.close();
        }
      },
      { seedDeviceRows: false },
    );
  },
);
