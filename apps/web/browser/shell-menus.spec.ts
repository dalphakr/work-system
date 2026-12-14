import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { conversationCommands } from "@work-system/protocol/conversations";
import { test } from "../../../tests/e2e/workspace";
import { chooseOpenPlacement, openPlacementMenu } from "./open-placement-menu";

async function menuItemLabels(page: Page) {
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  return menu.getByRole("menuitem").evaluateAll((items) =>
    items.map((el) => {
      const clone = el.cloneNode(true);
      if (clone instanceof HTMLElement) {
        for (const shortcut of clone.querySelectorAll(
          '[data-slot="context-menu-shortcut"]',
        )) {
          shortcut.remove();
        }
        return clone.textContent?.trim() ?? "";
      }
      return el.textContent?.trim() ?? "";
    }),
  );
}

test("floating tab, drawer header and sidebar right-click menus match the shell menu spec", async ({
  page,
  workspaceURL,
  modelProvider,
}, info) => {
  page.setDefaultTimeout(8000);
  const send = async (name: string, data: Record<string, unknown>) => {
    const result = await page.request.post(
      `${workspaceURL}/api/commands/${name}`,
      { data },
    );
    expect(result.ok(), `${name} HTTP ${result.status()}`).toBe(true);
    return result.json();
  };
  await send("setup.createOwner", {
    workspaceName: "Shell Menus QA",
    name: "Owner",
    email: "owner@example.test",
    password: randomUUID(),
  });
  await send("workspace_model.set", {
    baseUrl: modelProvider.url,
    modelId: "fixture",
    alias: "Fixture",
    apiKey: modelProvider.key,
  });
  const channel = conversationCommands.createChannel.output.parse(
    await send("channel.create", { name: "menu-check" }),
  );
  const threadBody = "Verify floating and drawer menus";
  const created = conversationCommands.createThread.output.parse(
    await send("thread.create", { channelId: channel.id, body: threadBody }),
  );
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: workspaceURL,
  });
  await page.goto(workspaceURL);

  const mainTabs = page.locator(".ws-top .ws-tab");
  const panes = page.locator(".ws-pane");
  const floatBar = page.getByRole("toolbar", { name: "Floating tabs" });
  const floatTabs = floatBar.locator(".ws-tab");
  const floatDialog = page.locator('[data-slot="floating-tab-dialog"]');
  const drawer = page.locator('[data-slot="drawer-tab"]');

  const homeNav = page.getByRole("navigation", { name: "Home", exact: true });

  for (const width of [1424, 710, 480]) {
    await page.setViewportSize({ width, height: 900 });
    if (width < 1024)
      await page
        .getByRole("button", { name: "Expand sidebar", exact: true })
        .click();
    await homeNav
      .getByRole("button", { name: channel.name, exact: true })
      .click({ button: "right" });
    const submenu = await openPlacementMenu(page);
    await expect(submenu.getByRole("menuitem")).toHaveText([
      "New tab",
      "Split view",
      "Floating tab",
    ]);
    await expect(submenu.locator('svg[aria-hidden="true"]')).toHaveCount(3);
    const bounds = await submenu.boundingBox();
    expect(bounds?.x).toBeGreaterThanOrEqual(0);
    expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(
      width + 1,
    );
    await page.screenshot({
      animations: "disabled",
      path: info.outputPath(`sidebar-open-placement-${width}.png`),
    });
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    if (width < 1024) {
      const collapse = page.getByRole("button", {
        name: "Collapse sidebar",
        exact: true,
      });
      if (await collapse.isVisible()) await collapse.click();
      await expect(
        page.getByRole("button", { name: "Expand sidebar", exact: true }),
      ).toBeVisible();
    }
  }
  await page.setViewportSize({ width: 1424, height: 900 });

  // The current page title in the frame's tab header has no action, so it opens the frame menu (02 shell menus row 1).
  await homeNav.getByRole("button", { name: "Sent", exact: true }).click();
  await expect(mainTabs.first()).toContainText("Sent");
  await panes
    .first()
    .locator('[data-slot="tab-header"] [aria-current="page"]')
    .first()
    .click({ button: "right" });
  expect(await menuItemLabels(page)).toEqual([
    "Reload",
    "Duplicate",
    "Copy link",
    "Move to floating tab",
    "Close",
    "Close other tabs",
    "Close tabs to the right",
  ]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  // Open channel in the main tab and move it to a floating tab.
  await homeNav
    .getByRole("button", { name: channel.name, exact: true })
    .click();
  await expect(
    panes.first().getByText(threadBody, { exact: true }).first(),
  ).toBeVisible();
  await mainTabs.first().getByRole("button").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Move to floating tab/ }).click();
  await expect(floatTabs).toHaveCount(1);
  await expect(floatDialog).toBeVisible();

  // 1. Floating tab list right-click menu: exact names, order, disabled state, reload & copy link.
  await floatTabs
    .first()
    .getByRole("button")
    .first()
    .click({ button: "right" });
  expect(await menuItemLabels(page)).toEqual([
    "Open in",
    "Reload",
    "Copy link",
    "Close",
    "Close other floating tabs",
  ]);
  await expect(
    page.getByRole("menuitem", { name: "Close other floating tabs" }),
  ).toBeDisabled();
  await page.getByRole("menuitem", { name: /^Copy link/ }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(new URL(`/#/channel/${channel.id}`, workspaceURL).href);

  // Floating tab Dialog header right-click menu: exact names, order, reload.
  const floatFrameId = await floatDialog
    .locator("[data-frame]")
    .first()
    .getAttribute("data-frame");
  expect(floatFrameId).toBeTruthy();
  const floatHeader = floatDialog.locator(
    ':scope > [data-slot="header"] header',
  );
  await floatHeader.click({ button: "right", position: { x: 16, y: 4 } });
  expect(await menuItemLabels(page)).toEqual([
    "Open in",
    "Reload",
    "Copy link",
    "Close",
    "Close other floating tabs",
  ]);
  const reloaded = page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        window.addEventListener(
          "work-system:reload-frame",
          (e) => resolve(e instanceof CustomEvent ? e.detail : ""),
          { once: true },
        );
      }),
  );
  await page.getByRole("menuitem", { name: /^Reload/ }).click();
  expect(await reloaded).toBe(floatFrameId);

  // Open a second floating tab and verify Close other floating tabs keeps only the target.
  await homeNav.getByRole("button", { name: "Sent", exact: true }).click();
  await expect(mainTabs.first()).toContainText("Sent");
  await mainTabs.first().getByRole("button").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Move to floating tab/ }).click();
  await expect(floatTabs).toHaveCount(2);
  await floatTabs
    .first()
    .getByRole("button")
    .first()
    .click({ button: "right" });
  const closeOthers = page.getByRole("menuitem", {
    name: "Close other floating tabs",
  });
  await expect(closeOthers).toBeEnabled();
  await closeOthers.click();
  await expect(floatTabs).toHaveCount(1);
  await expect(floatTabs.first()).toContainText(channel.name);

  // Open in new tab from floating tab list moves the frame into a new main tab right after active.
  await floatTabs
    .first()
    .getByRole("button")
    .first()
    .click({ button: "right" });
  const placementTrigger = page.getByRole("menuitem", {
    name: "Open in",
    exact: true,
  });
  await placementTrigger.press("ArrowRight");
  const placementMenu = page.locator(
    '[data-slot="context-menu-sub-content"]:visible',
  );
  const splitChoice = placementMenu.getByRole("menuitem", {
    name: "Split view",
    exact: true,
  });
  const tabChoice = placementMenu.getByRole("menuitem", {
    name: "New tab",
    exact: true,
  });
  await expect(splitChoice).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(tabChoice).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(floatTabs).toHaveCount(0);
  await expect(mainTabs).toHaveCount(2);
  await expect(mainTabs.nth(1)).toContainText(channel.name);
  await expect(panes).toHaveCount(1);

  // Move back to floating and Open in split view from floating tab list.
  await mainTabs.nth(1).getByRole("button").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Move to floating tab/ }).click();
  await expect(floatTabs).toHaveCount(1);
  await expect(mainTabs).toHaveCount(1);
  await floatTabs
    .first()
    .getByRole("button")
    .first()
    .click({ button: "right" });
  await chooseOpenPlacement(page, "Split view");
  await expect(floatTabs).toHaveCount(0);
  await expect(panes).toHaveCount(2);

  // Separate tabs so the channel is alone in a single-pane main tab for Drawer tests.
  await mainTabs.first().getByRole("button").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Separate tabs" }).click();
  await expect(panes).toHaveCount(1);
  await expect(
    panes.first().getByText(threadBody, { exact: true }).first(),
  ).toBeVisible();

  const openThreadDrawer = async () => {
    await panes
      .first()
      .getByRole("link", { name: "Open thread details", exact: true })
      .first()
      .click({ button: "right" });
    await chooseOpenPlacement(page, "Drawer");
    await expect(drawer).toBeVisible();
  };

  // 2. Drawer header right-click menu: exact names, order, Copy link, Move to floating tab, Open in new tab, Open in split view, Close.
  const rightClickDrawerHeader = () =>
    drawer
      .locator('[data-slot="header"] header')
      .click({ button: "right", position: { x: 16, y: 4 } });
  await openThreadDrawer();
  await drawer
    .locator('[data-slot="header-actions"]')
    .getByRole("button", { name: "Thread actions" })
    .click();
  const drawerPlacements = await openPlacementMenu(page);
  await expect(drawerPlacements.getByRole("menuitem")).toHaveText([
    "New tab",
    "Split view",
    "Floating tab",
  ]);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await rightClickDrawerHeader();
  expect(await menuItemLabels(page)).toEqual([
    "Open in",
    "Move to floating tab",
    "Copy link",
    "Close",
  ]);
  await page.getByRole("menuitem", { name: /^Copy link/ }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(new URL(`/#/thread/${created.id}`, workspaceURL).href);

  await rightClickDrawerHeader();
  await page.getByRole("menuitem", { name: /^Move to floating tab/ }).click();
  await expect(drawer).toHaveCount(0);
  await expect(floatTabs).toHaveCount(1);
  await floatDialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(floatTabs).toHaveCount(0);

  await openThreadDrawer();
  const tabsBeforeDrawerNew = await mainTabs.count();
  await rightClickDrawerHeader();
  await chooseOpenPlacement(page, "New tab");
  await expect(drawer).toHaveCount(0);
  await expect(mainTabs).toHaveCount(tabsBeforeDrawerNew + 1);
  await expect(
    panes.first().getByText(threadBody, { exact: true }).first(),
  ).toBeVisible();

  // Switch back to channel tab and test Drawer -> Open in split view & Close.
  await mainTabs
    .nth(tabsBeforeDrawerNew - 1)
    .getByRole("button")
    .first()
    .click();
  await openThreadDrawer();
  await rightClickDrawerHeader();
  await chooseOpenPlacement(page, "Split view");
  await expect(drawer).toHaveCount(0);
  await expect(panes).toHaveCount(2);

  await mainTabs
    .nth(tabsBeforeDrawerNew - 1)
    .getByRole("button")
    .first()
    .click({
      button: "right",
    });
  await page.getByRole("menuitem", { name: "Separate tabs" }).click();
  await mainTabs
    .nth(tabsBeforeDrawerNew - 1)
    .getByRole("button")
    .first()
    .click();
  await openThreadDrawer();
  await rightClickDrawerHeader();
  await page.getByRole("menuitem", { name: /^Close/ }).click();
  await expect(drawer).toHaveCount(0);

  // 3. Sidebar right-click menus: Workspace switcher, Account avatar, History Clear history.
  const workspaceButton = page.getByRole("button", { name: "Workspace menu" });
  await workspaceButton.click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "Members", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await workspaceButton.click();
  await expect(
    page.getByRole("menuitem", { name: "Members", exact: true }),
  ).toBeVisible();
  await workspaceButton.click();
  await expect(
    page.getByRole("menuitem", { name: "Members", exact: true }),
  ).toHaveCount(0);

  await page
    .getByRole("button", { name: "Account menu" })
    .click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: /^Settings(?:\s|$)/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await page.evaluate(() => location.assign("#/sent"));
  const backButton = page.getByRole("button", { name: "Back", exact: true });
  await expect(backButton).toBeEnabled();
  await page
    .getByRole("button", { name: "History", exact: true })
    .click({ button: "right" });
  expect(await menuItemLabels(page)).toEqual(["Show history", "Clear history"]);
  await page.getByRole("menuitem", { name: "Clear history" }).click();
  await expect(backButton).toBeDisabled();
});
