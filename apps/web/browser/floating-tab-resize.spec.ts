import { writeFile } from "node:fs/promises";
import { expect, type Locator, type Page } from "@playwright/test";
import { settingsCommands } from "@work-system/protocol/account-settings";
import { conversationCommands } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

const directions = [
  ["right", -80, 0, "col-resize"],
  ["bottom", 0, -74, "row-resize"],
  ["left", -100, 0, "col-resize"],
  ["top", 0, -82, "row-resize"],
  ["top-left", -44, -42, "nwse-resize"],
  ["top-right", 44, -28, "nesw-resize"],
  ["bottom-right", 25, 45, "nwse-resize"],
  ["bottom-left", -31, 18, "nesw-resize"],
] as const;

async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error("Expected a visible element");
  return rect;
}

function edgePoint(rect: Awaited<ReturnType<typeof box>>, side: string) {
  return {
    x:
      rect.x +
      rect.width *
        (side.includes("left") ? 0 : side.includes("right") ? 1 : 0.5),
    y:
      rect.y +
      rect.height *
        (side.includes("top") ? 0 : side.includes("bottom") ? 1 : 0.5),
  };
}

async function drag(page: Page, x: number, y: number, dx: number, dy: number) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await page.mouse.up();
}

const rounded = (r: Awaited<ReturnType<typeof box>>) =>
  [r.x, r.y, r.width, r.height].map(Math.round);

test("resizes the floating tab at every edge without disturbing its contents or tab movement", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const viewport = { width: 1728, height: 1084 };
  const context = await browser.newContext({
    baseURL: workspaceURL,
    viewport,
    colorScheme: "light",
  });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(context.request, peer.request, modelProvider);
    await invoke(context.request, settingsCommands.preferences, {
      floatingClickOutside: "minimize",
    });
    const channel = await invoke(
      context.request,
      conversationCommands.createChannel,
      {
        name: "Floating resize",
      },
    );
    for (let i = 1; i <= 24; i++) {
      await invoke(context.request, conversationCommands.createThread, {
        channelId: channel.id,
        body: `Planning note ${i}`,
      });
    }

    const page = await context.newPage();
    const floats = page.getByRole("toolbar", { name: "Floating tabs" });
    const dialog = page.locator('[data-slot="floating-tab-dialog"]:visible');
    async function openFloating(hash: string) {
      await floats.getByRole("button", { name: "New floating tab" }).click();
      await page.evaluate((route) => location.assign(route), hash);
      await expect(dialog).toHaveCount(1);
    }
    const take = (name: string) =>
      page.screenshot({
        path: info.outputPath(`${name}.png`),
        animations: "disabled",
      });

    await page.goto("/#/sent");
    await openFloating(`#/channel/${channel.id}`);
    await expect(
      dialog.getByText("Planning note 24", { exact: true }),
    ).toBeVisible();
    const initial = await box(dialog);
    expect(rounded(initial)).toEqual([1244, 331, 480, 720]);
    await take("default");
    const results: Record<string, number[]> = { initial: rounded(initial) };

    for (const [side, dx, dy, cursor] of directions) {
      await test.step(side, async () => {
        const before = await box(dialog);
        const { x, y } = edgePoint(before, side);
        await page.mouse.move(x, y);
        const hover = await page.evaluate(
          ({ x, y }) => {
            const hit = document.elementFromPoint(x, y);
            return [
              hit?.getAttribute("data-floating-resize"),
              hit && getComputedStyle(hit).cursor,
            ];
          },
          { x, y },
        );
        expect(hover).toEqual([side, cursor]);
        await page.mouse.down();
        await page.mouse.move(x + dx, y + dy, { steps: 8 });
        await expect(
          page.locator(`[data-floating-resize="${side}"]:visible`),
        ).toHaveAttribute("data-resizing", "true");
        await expect(page.locator(".ws-shell")).not.toHaveAttribute(
          "data-dragging",
        );
        if (side === "bottom-left") await take("resizing");
        await page.mouse.up();
        await expect(dialog).toHaveCount(1);
        const west = side.includes("left");
        const north = side.includes("top");
        const expected = [
          before.x + (west ? dx : 0),
          before.y + (north ? dy : 0),
          before.width + (west ? -dx : dx),
          before.height + (north ? -dy : dy),
        ].map(Math.round);
        results[side] = rounded(await box(dialog));
        expect(results[side]).toEqual(expected);
      });
    }
    await take("resized");
    const preferred = await box(dialog);

    await test.step("selection, wheel and draft survive resize", async () => {
      const list = dialog.locator('[data-slot="thread-list"]');
      const body = await box(list);
      const composer = dialog.getByRole("textbox").last();
      await composer.click();
      await composer.pressSequentially("Unsent geometry draft");
      const word = await composer.evaluate((el) => {
        const node = el.querySelector("p")?.firstChild;
        if (!node) throw new Error("Expected the draft text");
        const range = document.createRange();
        range.setStart(node, 0);
        range.setEnd(node, 6);
        const r = range.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
      await page.mouse.dblclick(word.x, word.y);
      const readSelection = () =>
        page.evaluate(() => getSelection()?.toString());
      const selection = await readSelection();
      expect(selection).toBe("Unsent");
      const { x, y } = edgePoint(preferred, "left");
      await drag(page, x, y, -20, 0);
      expect(await readSelection()).toBe(selection);
      const scroll = await list.evaluate((el) => el.scrollTop);
      await page.mouse.move(body.x + body.width / 2, body.y + body.height / 2);
      await page.mouse.wheel(0, -250);
      await expect
        .poll(() => list.evaluate((el) => el.scrollTop))
        .toBeLessThan(scroll);
      await expect(composer).toContainText("Unsent geometry draft");
    });

    const remembered = rounded(await box(dialog));
    const floatingTab = floats.getByRole("button", {
      name: /^(?!Close ).*Floating resize$/,
    });
    await dialog.getByRole("button", { name: "Minimize", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await floatingTab.click();
    await expect(dialog.getByRole("textbox").last()).toContainText(
      "Unsent geometry draft",
    );
    expect(rounded(await box(dialog))).toEqual(remembered);

    await openFloating("#/later");
    expect(rounded(await box(dialog))).toEqual(rounded(initial));
    await floatingTab.click();
    await expect(dialog.getByRole("textbox").last()).toContainText(
      "Unsent geometry draft",
    );
    expect(rounded(await box(dialog))).toEqual(remembered);

    for (const narrow of [
      { width: 710, height: 620 },
      { width: 480, height: 480 },
    ]) {
      await page.setViewportSize(narrow);
      await expect
        .poll(async () => {
          const { x, y, width, height } = await box(dialog);
          return (
            x >= 4 &&
            y >= 45 &&
            x + width <= narrow.width - 4 &&
            y + height <= narrow.height - 33
          );
        })
        .toBe(true);
      results[`viewport-${narrow.width}`] = rounded(await box(dialog));
      await take(`viewport-${narrow.width}`);
    }
    await page.setViewportSize(viewport);
    await expect
      .poll(async () => rounded(await box(dialog)))
      .toEqual(remembered);

    const closeToMinimum = await box(dialog);
    const { x, y } = edgePoint(closeToMinimum, "top-left");
    await drag(
      page,
      x,
      y,
      closeToMinimum.width - 10,
      closeToMinimum.height - 10,
    );
    const minimum = await box(dialog);
    results.minimum = rounded(minimum);
    expect([minimum.width, minimum.height]).toEqual([320, 320]);
    expect(minimum.x + minimum.width).toBe(
      closeToMinimum.x + closeToMinimum.width,
    );
    expect(minimum.y + minimum.height).toBe(
      closeToMinimum.y + closeToMinimum.height,
    );
    const topLeft = edgePoint(minimum, "top-left");
    await drag(page, topLeft.x, topLeft.y, 1 - topLeft.x, 45 - topLeft.y);
    let enlarged = await box(dialog);
    const bottomRight = edgePoint(enlarged, "bottom-right");
    await drag(
      page,
      bottomRight.x,
      bottomRight.y,
      viewport.width - 1 - bottomRight.x,
      viewport.height - 1 - bottomRight.y,
    );
    enlarged = await box(dialog);
    results.maximum = rounded(enlarged);
    expect(results.maximum).toEqual([4, 49, 1720, 1002]);

    const keyboardEdge = page.getByRole("separator", {
      name: "Resize floating tab from the right",
    });
    await keyboardEdge.focus();
    await keyboardEdge.press("ArrowLeft");
    expect((await box(dialog)).width).toBe(enlarged.width - 16);

    const top = page.locator(".ws-top");
    const header = await box(dialog.locator("[data-window-drag]").first());
    const drop = await box(top.locator("[data-tab-end]"));
    await drag(
      page,
      header.x + 6,
      header.y + 7,
      drop.x + drop.width / 2 - header.x - 6,
      drop.y + drop.height / 2 - header.y - 7,
    );
    await expect(dialog).toHaveCount(0);
    await expect(
      top.getByRole("button", { name: /^(?!Close ).*Floating resize$/ }),
    ).toBeVisible();
    await expect(floatingTab).toHaveCount(0);
    await writeFile(
      info.outputPath("geometry.json"),
      JSON.stringify(results, null, 2),
    );
  } finally {
    await peer.close();
    await context.close();
  }
});
