import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, type Locator, type Page } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

const longName =
  "release coordination for the quarterly planning and launch readiness review";

async function center(item: Locator) {
  const box = await item.boundingBox();
  if (!box) throw Error("Expected a visible element");
  return [box.x + box.width / 2, box.y + box.height / 2] as const;
}

async function drag(page: Page, from: Locator, to: Locator, x: number) {
  const start = await center(from);
  const box = await to.boundingBox();
  if (!box) throw Error("Expected a visible drop target");
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * x, box.y + box.height / 2, {
    steps: 18,
  });
}

async function endMarker(item: Locator) {
  // The insertion marker belongs to the gap next to the plus button.
  const marker = await item.evaluate((button) => {
    const style = getComputedStyle(button, "::before");
    return {
      width: style.width,
      height: style.height,
      left: style.left,
      color: style.backgroundColor,
      position: style.position,
      pointer: style.pointerEvents,
    };
  });
  expect(marker.position).toBe("absolute");
  expect(marker.width).toBe("2px");
  expect(Number.parseFloat(marker.height)).toBeGreaterThanOrEqual(30);
  expect(Number.parseFloat(marker.left)).toBeLessThan(0);
  expect(marker.color).not.toBe("rgba(0, 0, 0, 0)");
  expect(marker.pointer).toBe("none");
  return marker;
}

/** Reads the window header row: action labels, vertical centers and the bottom line. */
async function headerRow(window: Locator) {
  return window
    .locator('[data-slot="header"]')
    .first()
    .evaluate((row) => {
      const win = row.closest(
        '[data-slot="floating-tab-dialog"],[data-slot="drawer-tab"]',
      );
      const rect = row.getBoundingClientRect();
      const actions = [
        ...row.querySelectorAll('[data-slot="header-actions"] button'),
      ].filter((b) => (b as HTMLElement).offsetParent !== null);
      const all = [...row.querySelectorAll("button")].filter(
        (b) => (b as HTMLElement).offsetParent !== null,
      );
      const title = [
        ...row.querySelectorAll("h1,h2,[data-slot=tab-title],span"),
      ]
        .map((e) => e as HTMLElement)
        .find((e) => e.offsetParent !== null && e.textContent?.trim());
      const mid = (e: Element) => {
        const r = e.getBoundingClientRect();
        return r.top + r.height / 2;
      };
      const inner = [...row.querySelectorAll("header")].map(
        (h) => getComputedStyle(h).borderBottomWidth,
      );
      // The title box must end before the first window action instead of running under it.
      const titleBox = (
        title?.closest("button") ?? title
      )?.getBoundingClientRect();
      const firstAction = actions[0]?.getBoundingClientRect();
      return {
        labels: all.map((b) => b.getAttribute("aria-label") ?? b.textContent),
        actionLabels: actions.map((b) => b.getAttribute("aria-label")),
        actionSizes: actions.map((b) => {
          const r = b.getBoundingClientRect();
          return [Math.round(r.width), Math.round(r.height)];
        }),
        centers: all.map((b) => Math.round(mid(b))),
        titleCenter: title ? Math.round(mid(title)) : null,
        titleOverflow: title ? title.scrollWidth > title.clientWidth : null,
        titleGap:
          titleBox && firstAction
            ? Math.round(firstAction.left - titleBox.right)
            : null,
        rowWidth: Math.round(rect.width),
        windowWidth: Math.round(win?.getBoundingClientRect().width ?? -1),
        rowBorder: getComputedStyle(row).borderBottomWidth,
        innerBorders: inner,
        actionsRight: Math.round(
          rect.right -
            (row
              .querySelector('[data-slot="header-actions"]')
              ?.getBoundingClientRect().right ?? 0),
        ),
      };
    });
}

function expectAligned(row: Awaited<ReturnType<typeof headerRow>>) {
  expect(row.rowBorder).toBe("1px");
  for (const width of row.innerBorders) expect(width).toBe("0px");
  expect(Math.abs(row.rowWidth - row.windowWidth)).toBeLessThanOrEqual(2);
  const min = Math.min(...row.centers),
    max = Math.max(...row.centers);
  expect(max - min).toBeLessThanOrEqual(2);
  if (row.titleCenter !== null)
    expect(Math.abs(row.titleCenter - min)).toBeLessThanOrEqual(3);
  if (row.titleGap !== null) expect(row.titleGap).toBeGreaterThanOrEqual(0);
  for (const [w, h] of row.actionSizes) {
    expect(w).toBe(row.actionSizes[0]?.[0]);
    expect(h).toBe(row.actionSizes[0]?.[1]);
  }
}

test("floating tab header, Minimize, click outside setting and end drop marker (02 S-42, S-43, S-53, S-64)", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const receipt: Record<string, unknown> = {};
  const author = await browser.newContext({ baseURL: workspaceURL });
  try {
    const owner = await author.request.post("/api/commands/setup.createOwner", {
      data: {
        workspaceName: "Floating tabs",
        name: "Owner",
        email: "floating@example.test",
        password: randomUUID(),
      },
    });
    expect(owner.status()).toBe(200);
    const model = await author.request.post(
      "/api/commands/workspace_model.set",
      {
        data: {
          baseUrl: modelProvider.url,
          modelId: "integration-model",
          alias: "Fixture",
          apiKey: modelProvider.key,
        },
      },
    );
    expect(model.status()).toBe(200);
    const channel = await invoke(author.request, c.createChannel, {
      name: longName,
    });
    let first = "";
    for (let i = 0; i < 24; i++) {
      const thread = await invoke(author.request, c.createThread, {
        channelId: channel.id,
        body: "Planning note " + (i + 1),
      });
      if (!first) first = (thread as { id: string }).id;
    }
    // A pasted thread URL is stored as a thread:// reference and shows as a chip (01 T-10).
    await invoke(author.request, c.createThread, {
      channelId: channel.id,
      body: `Follow up in [Planning note 1](thread://${first})`,
    });
    const session = await author.storageState();

    const openFloating = async (page: Page, hash: string) => {
      await page
        .getByRole("toolbar", { name: "Floating tabs" })
        .getByRole("button", { name: "New floating tab" })
        .click();
      await page.evaluate((h) => location.assign(h), hash);
      const dialog = page.locator('[data-slot="floating-tab-dialog"]:visible');
      await expect(dialog).toHaveCount(1);
      return dialog;
    };

    const shapes: Record<string, unknown> = {};
    // 784 is the window whose Tab Area is 480 (PM's third width); 480 is below the 800 minimum window.
    for (const width of [1424, 710, 784, 480])
      for (const [scheme, height] of [
        ["light", 900],
        ["dark", 900],
        ["light", 520],
      ] as const)
        await test.step(width + " " + scheme + " " + height, async () => {
          const context = await browser.newContext({
            baseURL: workspaceURL,
            storageState: session,
            viewport: { width, height },
            colorScheme: scheme,
          });
          try {
            const page = await context.newPage();
            await page.goto("/#/sent");
            // The app theme is the dark class on the root element.
            if (scheme === "dark")
              await page.evaluate(() =>
                document.documentElement.classList.add("dark"),
              );
            const dialog = await openFloating(page, "#/channel/" + channel.id);
            await expect(dialog).toContainText(longName.slice(0, 12));
            await page.waitForTimeout(400);
            const row = await headerRow(dialog);
            shapes[width + "-" + scheme + "-" + height] = row;
            expect(row.actionLabels.slice(-3)).toEqual([
              "Minimize",
              "Open in split view",
              "Close",
            ]);
            for (const moved of ["Members", "Notifications", "Search"])
              expect(row.labels.join("|")).not.toContain(moved);
            expectAligned(row);
            // A narrow Tab Area must not squeeze the Dialog below its 480 width or push it out of the window.
            const box = await dialog.boundingBox();
            expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
            expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(
              width,
            );
            expect(box?.width ?? 0).toBeGreaterThanOrEqual(
              Math.min(480, width - 8) - 1,
            );
            await page.screenshot({
              path: info.outputPath(
                "channel-" + width + "-" + scheme + "-" + height + ".png",
              ),
            });
          } finally {
            await context.close();
          }
        });
    receipt.channelHeaders = shapes;

    const context = await browser.newContext({
      baseURL: workspaceURL,
      storageState: session,
      viewport: { width: 1424, height: 900 },
    });
    try {
      const page = await context.newPage();
      await page.goto("/#/sent");
      const floats = page.getByRole("toolbar", { name: "Floating tabs" });
      const top = page.locator(".ws-top");

      await test.step("end drop markers", async () => {
        await top
          .getByRole("button", { name: "New tab", exact: true })
          .last()
          .click();
        await page.evaluate(() => location.assign("#/later"));
        await expect(top.locator(".ws-tab").nth(1)).toContainText("Later");
        const mainEnd = top.locator(
          '[data-tab-list="horizontal"] [data-tab-end]',
        );
        await expect(mainEnd).toHaveCount(1);
        await drag(
          page,
          top.locator(".ws-tab").first().getByRole("button").first(),
          mainEnd,
          0.2,
        );
        const mainList = top.locator('[data-tab-list="horizontal"]');
        await expect(mainList).toHaveAttribute("data-drop-end", "true");
        const mainMarker = await endMarker(mainEnd);
        expect(
          await mainList.evaluate((e) => getComputedStyle(e).borderRightWidth),
        ).toBe("0px");
        await page.screenshot({ path: info.outputPath("drop-main-end.png") });
        await page.mouse.up();
        await expect(top.locator(".ws-tab").last()).toContainText("Sent");

        const plus = floats.locator("[data-tab-end]");
        await drag(
          page,
          top.locator(".ws-tab").first().getByRole("button").first(),
          plus,
          0.5,
        );
        await expect(floats).toHaveAttribute("data-drop-end", "true");
        const emptyMarker = await endMarker(plus);
        await page.screenshot({
          path: info.outputPath("drop-floating-empty.png"),
        });
        await page.mouse.up();
        await expect(floats.locator(".ws-tab")).toHaveCount(1);
        await page.keyboard.press("Escape");

        await top
          .getByRole("button", { name: "New tab", exact: true })
          .last()
          .click();
        await drag(
          page,
          top.locator(".ws-tab").first().getByRole("button").first(),
          plus,
          0.5,
        );
        await expect(floats).toHaveAttribute("data-drop-end", "true");
        const tabPlusLeft = (await plus.boundingBox())?.x ?? 0;
        const lastTabRight = await floats
          .locator(".ws-tab")
          .last()
          .evaluate((e) => e.getBoundingClientRect().right);
        expect(lastTabRight).toBeLessThanOrEqual(tabPlusLeft + 1);
        await endMarker(plus);
        await page.screenshot({
          path: info.outputPath("drop-floating-end.png"),
        });
        await page.mouse.up();
        await expect(floats.locator(".ws-tab")).toHaveCount(2);
        receipt.dropMarkers = { mainMarker, emptyMarker };
      });

      const dialog = page.locator('[data-slot="floating-tab-dialog"]:visible');
      await test.step("Minimize keeps the tab, draft and scroll", async () => {
        if (await dialog.count()) await page.keyboard.press("Escape");
        const opened = await openFloating(page, "#/channel/" + channel.id);
        const composer = opened.getByRole("textbox").last();
        await composer.click();
        await composer.pressSequentially("Unsent floating draft");
        const scroller = opened
          .locator("[data-slot=scroll-area-viewport], .overflow-y-auto")
          .first();
        const scrollShape = (e: Element) => ({
          top: Math.round(e.scrollTop),
          client: e.clientHeight,
        });
        // The thread list is column-reverse: 0 is the newest message and
        // older messages have negative offsets. Scroll a third of the way up.
        await scroller.evaluate((e) => {
          e.scrollTop = -Math.round(e.scrollHeight / 3);
        });
        // The frame saves its scroll position 200 ms after the last scroll event.
        await page.waitForTimeout(400);
        const shapeBefore = await scroller.evaluate(scrollShape);
        const scrollBefore = shapeBefore.top;
        expect(scrollBefore).toBeLessThan(-200);
        const tabCount = await floats.locator(".ws-tab").count();
        await opened
          .getByRole("button", { name: "Minimize", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        await expect(floats.locator(".ws-tab")).toHaveCount(tabCount);
        await page.screenshot({ path: info.outputPath("minimized.png") });
        await floats
          .locator(".ws-tab")
          .last()
          .getByRole("button")
          .first()
          .click();
        await expect(dialog).toHaveCount(1);
        await expect(dialog.getByRole("textbox").last()).toContainText(
          "Unsent floating draft",
        );
        const reopenedScroller = dialog
          .locator("[data-slot=scroll-area-viewport], .overflow-y-auto")
          .first();
        // The focused composer is taller than the idle one, so the list may
        // shift by at most that height change when the dialog reopens.
        await expect
          .poll(async () => {
            const after = await reopenedScroller.evaluate(scrollShape);
            return (
              Math.abs(after.top - scrollBefore) -
              Math.abs(after.client - shapeBefore.client)
            );
          })
          .toBeLessThanOrEqual(2);
        const shapeAfter = await reopenedScroller.evaluate(scrollShape);
        receipt.minimize = { tabCount, shapeBefore, shapeAfter };
      });

      const pane = page.locator(".ws-pane:visible").first();
      const clickPane = async () => {
        const box = await pane.boundingBox();
        if (!box) throw Error("Expected the main pane");
        await page.mouse.click(box.x + 24, box.y + box.height - 24);
      };

      await test.step("Keep open is the default", async () => {
        await clickPane();
        await expect(dialog).toHaveCount(1);
      });

      const setOutside = async (value: "keepOpen" | "minimize") => {
        await page.getByRole("button", { name: "Account menu" }).click();
        await page.getByRole("menuitem", { name: /^Settings(?:\s|$)/ }).click();
        const select = page.getByLabel("Click outside a floating tab", {
          exact: true,
        });
        await expect(select).toHaveValue(
          value === "minimize" ? "keepOpen" : "minimize",
        );
        const update = page.waitForResponse(
          (r) =>
            r.url().endsWith("/me.updatePreferences") &&
            r.request().method() === "POST",
        );
        await select.selectOption(value);
        expect((await update).status()).toBe(200);
        await expect(select).toHaveValue(value);
        await page.screenshot({
          path: info.outputPath("settings-" + value + ".png"),
        });
        await page.keyboard.press("Escape");
      };

      await test.step("Minimize on outside press", async () => {
        await setOutside("minimize");
        if (!(await dialog.count()))
          await floats
            .locator(".ws-tab")
            .last()
            .getByRole("button")
            .first()
            .click();
        await expect(dialog).toHaveCount(1);
        // Pressing inside the Dialog, on the floating tab list and on a menu it opened keeps it open.
        await dialog.getByRole("textbox").last().click();
        await expect(dialog).toHaveCount(1);
        // An empty spot of the floating tab list: no tab and no + button, which keep their own actions.
        const listSpot = await floats.evaluate((list) => {
          const r = list.getBoundingClientRect();
          const y = r.top + r.height / 2;
          for (let x = r.left + 1; x < r.right - 1; x += 2) {
            const hit = document.elementFromPoint(x, y);
            if (hit && list.contains(hit) && !hit.closest("button,.ws-tab"))
              return [x, y] as const;
          }
          return null;
        });
        receipt.floatingListSpot = listSpot;
        if (listSpot) {
          await page.mouse.click(listSpot[0], listSpot[1]);
          await expect(dialog).toHaveCount(1);
        }
        await dialog.getByRole("button", { name: "Channel actions" }).click();
        const menu = page.getByRole("menu");
        await expect(menu).toBeVisible();
        const menuBox = await menu.boundingBox();
        if (!menuBox) throw Error("Expected the menu");
        await page.mouse.move(menuBox.x + 4, menuBox.y + 2);
        await page.mouse.down();
        await page.mouse.up();
        await expect(dialog).toHaveCount(1);
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(1);
        // A drag that starts outside is not a click.
        const box = await pane.boundingBox();
        if (!box) throw Error("Expected the main pane");
        await page.mouse.move(box.x + 24, box.y + box.height - 24);
        await page.mouse.down();
        await page.mouse.move(box.x + 120, box.y + box.height - 60, {
          steps: 6,
        });
        await page.mouse.up();
        await expect(dialog).toHaveCount(1);
        const floatingTabs = await floats.locator(".ws-tab").count();
        await clickPane();
        await expect(dialog).toHaveCount(0);
        await expect(floats.locator(".ws-tab")).toHaveCount(floatingTabs);
        await floats
          .locator(".ws-tab")
          .last()
          .getByRole("button")
          .first()
          .click();
        await expect(dialog.getByRole("textbox").last()).toContainText(
          "Unsent floating draft",
        );
      });

      await test.step("the setting survives reload", async () => {
        await page.reload();
        await page.getByRole("button", { name: "Account menu" }).click();
        await page.getByRole("menuitem", { name: /^Settings(?:\s|$)/ }).click();
        await expect(
          page.getByLabel("Click outside a floating tab", { exact: true }),
        ).toHaveValue("minimize");
        await page.keyboard.press("Escape");
        await floats
          .locator(".ws-tab")
          .last()
          .getByRole("button")
          .first()
          .click();
        await expect(dialog).toHaveCount(1);
        await clickPane();
        await expect(dialog).toHaveCount(0);
        await setOutside("keepOpen");
        await floats
          .locator(".ws-tab")
          .last()
          .getByRole("button")
          .first()
          .click();
        await clickPane();
        await expect(dialog).toHaveCount(1);
      });

      const screens: Record<string, unknown> = {};
      await test.step("other floating screens", async () => {
        for (const [name, hash] of [
          ["thread", "#/thread/" + first],
          ["later", "#/later"],
          ["profile", "#/profile"],
          ["sent", "#/sent"],
        ] as const) {
          await page.evaluate((h) => location.assign(h), hash);
          await page.waitForTimeout(500);
          await expect(dialog).toHaveCount(1);
          const row = await headerRow(dialog);
          screens[name] = row;
          expect(row.actionLabels.slice(-3)).toEqual([
            "Minimize",
            "Open in split view",
            "Close",
          ]);
          expectAligned(row);
          await page.screenshot({
            path: info.outputPath("floating-" + name + ".png"),
          });
          if (name === "profile") {
            // #/profile also opens the Account settings modal over the shell.
            const settings = page.locator(
              '[data-slot="dialog-portal"] header.h-14',
            );
            await expect(settings).toHaveCount(1);
            await page.keyboard.press("Escape");
            await expect(settings).toHaveCount(0);
            await expect(dialog).toHaveCount(1);
          }
        }
        await page.evaluate(() =>
          document.documentElement.classList.add("dark"),
        );
        await page.evaluate((h) => location.assign(h), "#/thread/" + first);
        await page.waitForTimeout(500);
        await page.screenshot({
          path: info.outputPath("floating-thread-dark.png"),
        });
        await page.evaluate(() =>
          document.documentElement.classList.remove("dark"),
        );
      });
      receipt.screens = screens;

      await test.step("a floating action opens a new tab and a body reference opens its own Drawer", async () => {
        const refocus = () =>
          dialog
            .locator('[data-slot="header"]')
            .first()
            .click({ position: { x: 8, y: 8 } });
        await refocus();
        await page.evaluate(
          (h) => location.assign(h),
          `#/channel/${channel.id}`,
        );
        await expect(dialog).toContainText("Planning note");
        const tabs = top.locator(".ws-tab");
        const before = await tabs.count();
        // The channel search shortcut navigates as a button press, like Search in channel.
        await refocus();
        await page.keyboard.press("ControlOrMeta+f");
        await expect(tabs).toHaveCount(before + 1);
        await expect(page.locator(".ws-pane:visible")).toHaveCount(1);
        await expect(dialog).toHaveCount(1);
        await page.screenshot({ path: info.outputPath("p238-button.png") });
        // The floating channel still shows the follow-up post with the reference chip.
        const link = dialog
          .locator('[data-slot="thread-reference-chip"]')
          .filter({
            hasText: /Planning note 1$/,
          });
        await expect(link).toBeVisible();
        await link.click();
        const drawer = dialog.locator('[data-slot="drawer-tab"]:visible');
        await expect(drawer).toContainText("Planning note 1");
        await expect(tabs).toHaveCount(before + 1);
        await expect(page.locator(".ws-pane:visible")).toHaveCount(1);
        await expect(dialog).toHaveCount(1);
        await page.screenshot({
          path: info.outputPath("reference-drawer.png"),
        });
        await drawer
          .getByRole("button", { name: "Close", exact: true })
          .click();
        await expect(drawer).toHaveCount(0);
        // Explicit background opening overrides the body reference's default.
        await link.click({ modifiers: ["ControlOrMeta"] });
        await expect(tabs).toHaveCount(before + 2);
        await expect(drawer).toHaveCount(0);
        await expect(dialog).toHaveCount(1);
        await page.screenshot({ path: info.outputPath("p238-link.png") });
        receipt.p238 = { before, after: await tabs.count() };
      });

      await test.step("main Drawer header has no Minimize", async () => {
        await page.evaluate(
          (h) => location.assign(h),
          "#/channel/" + channel.id,
        );
        // The open Dialog covers the pane's right edge, so minimize it first.
        await dialog.getByRole("button", { name: "Minimize" }).click();
        await expect(dialog).toHaveCount(0);
        const tab = floats
          .locator(".ws-tab")
          .last()
          .getByRole("button")
          .first();
        await drag(page, tab, pane, 0.995);
        await page.mouse.up();
        const drawer = page.locator('[data-slot="drawer-tab"]:visible');
        await expect(drawer).toHaveCount(1);
        await page.waitForTimeout(400);
        const row = await headerRow(drawer);
        receipt.drawer = row;
        expect(row.actionLabels).not.toContain("Minimize");
        expect(row.actionLabels.slice(-2)).toEqual([
          "Open in split view",
          "Close",
        ]);
        expectAligned(row);
        await page.screenshot({ path: info.outputPath("main-drawer.png") });
      });
    } finally {
      await context.close();
    }
  } finally {
    await writeFile(
      info.outputPath("receipt.json"),
      JSON.stringify(receipt, null, 2),
    );
    await author.close();
  }
});
