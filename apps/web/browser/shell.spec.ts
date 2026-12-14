import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { conversationCommands } from "@work-system/protocol/conversations";
import { test } from "../../../tests/e2e/workspace";
import { chooseOpenPlacement } from "./open-placement-menu";

test("channel and thread keep independent history across splits, drawers and floating tabs", async ({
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
    workspaceName: "Work System",
    name: "Workspace Owner",
    email: "owner@example.test",
    password: randomUUID(),
  });
  await send("workspace_model.set", {
    baseUrl: modelProvider.url,
    modelId: "integration-model",
    alias: "Integration model",
    apiKey: modelProvider.key,
  });
  const channel = conversationCommands.createChannel.output.parse(
    await send("channel.create", { name: "installed-fixture" }),
  );
  const root = "Review the account invitation";
  const created = conversationCommands.createThread.output.parse(
    await send("thread.create", { channelId: channel.id, body: root }),
  );
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(workspaceURL);
  await page.getByRole("button", { name: "Workspace menu" }).click();
  await page.getByRole("menuitem", { name: "Members", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "Search members", exact: true }),
  ).toBeVisible();
  const channelsNav = page.getByRole("navigation", {
    name: "Home",
    exact: true,
  });
  await channelsNav
    .getByRole("button", { name: channel.name, exact: true })
    .click();
  const panes = page.locator(".ws-pane");
  await expect(panes).toHaveCount(1);
  const channelTabName = /^Work System \| installed-fixture(?:\s*,.*)?$/;
  const channelTab = page
    .locator(".ws-top .ws-tab")
    .getByRole("button", { name: channelTabName });
  await expect(channelTab.locator("span.truncate")).toHaveText(
    `Work System | ${channel.name}`,
  );
  await expect(channelTab.locator("svg.lucide-hash")).toHaveCount(1);
  await channelTab.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to floating tab" }).click();
  const channelWindow = page.locator('[data-slot="floating-tab-dialog"]');
  const narrowHeader = channelWindow.locator(
    '[data-frame-header-layout="narrow"]',
  );
  await expect(narrowHeader).toBeVisible();
  await expect(
    channelWindow.getByRole("button", { name: "Search in channel" }),
  ).toHaveCount(0);
  const channelTitle = narrowHeader.getByRole("button", {
    name: channel.name,
    exact: true,
  });
  const channelHeaderActions = channelWindow.locator(
    ':scope > [data-slot="header"] [data-slot="header-actions"]',
  );
  const channelActions = channelHeaderActions.getByRole("button", {
    name: "Channel actions",
  });
  await channelTitle.focus();
  await page.keyboard.press("Tab");
  await expect(channelActions).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("menuitem", { name: "Channel details" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await channelActions.click({ trial: true });
  await channelHeaderActions
    .getByRole("button", { name: "Minimize", exact: true })
    .click({ trial: true });
  await channelHeaderActions
    .getByRole("button", { name: "Open in split view", exact: true })
    .click({ trial: true });
  await channelHeaderActions
    .getByRole("button", { name: "Close", exact: true })
    .click({ trial: true });
  const rowLink = channelWindow
    .getByRole("link", { name: "Open thread details", exact: true })
    .first();
  await rowLink.hover();
  await page.mouse.down();
  const bottomDrawer = channelWindow.locator(
    '[data-slot="drawer-tab"][data-side="bottom"]',
  );
  await expect(bottomDrawer).toBeVisible();
  await page.mouse.up();
  await expect(
    bottomDrawer.locator('[data-frame-header-layout="drawer"]'),
  ).toBeVisible();
  const threadActions = bottomDrawer
    .locator('[data-slot="header-actions"]')
    .getByRole("button", { name: "Thread actions" });
  await threadActions.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(threadActions).toBeFocused();
  await bottomDrawer
    .getByRole("button", { name: "Open in split view", exact: true })
    .click({ trial: true });
  await bottomDrawer
    .getByRole("button", { name: "Close", exact: true })
    .click({ trial: true });
  const headerBox = await channelWindow
    .locator(':scope > [data-slot="header"]')
    .boundingBox();
  const drawerBox = await bottomDrawer.boundingBox();
  if (!headerBox || !drawerBox)
    throw new Error("Missing floating header or drawer");
  expect(drawerBox.y).toBeGreaterThanOrEqual(
    headerBox.y + headerBox.height - 1,
  );
  expect(Math.abs(drawerBox.width - headerBox.width)).toBeLessThan(2);
  await page.screenshot({
    animations: "disabled",
    path: info.outputPath("floating-bottom-drawer.png"),
  });
  const floatingTab = page
    .getByRole("toolbar", { name: "Floating tabs" })
    .getByRole("button", { name: channelTabName });
  await floatingTab.click();
  await expect(channelWindow).toHaveCount(0);
  await floatingTab.click();
  await expect(channelWindow).toBeVisible();
  await expect(bottomDrawer).toHaveCount(0);
  await channelWindow
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await channelsNav
    .getByRole("button", { name: channel.name, exact: true })
    .click();
  await expect(panes).toHaveCount(1);
  const open = panes
    .first()
    .getByRole("link", { name: "Open thread details", exact: true })
    .first();
  await open.click();
  await expect(panes).toHaveCount(2);
  await expect(
    panes.nth(1).getByText(root, { exact: true }).first(),
  ).toBeVisible();
  const geometry = await panes.evaluateAll((elements) =>
    elements.map((e) => {
      const r = e.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    }),
  );
  expect(geometry[1]?.x).toBeGreaterThan(geometry[0]?.x ?? 0);
  expect(Math.abs((geometry[0]?.w ?? 0) - (geometry[1]?.w ?? 0))).toBeLessThan(
    2,
  );
  await page.screenshot({
    animations: "disabled",
    path: info.outputPath("landscape-split.png"),
  });
  const bar = page.locator(".ws-top");
  const threadTab = bar
    .locator(".ws-tab")
    .getByRole("button", { name: `Workspace Owner ${root}`, exact: true });
  await expect(threadTab.locator("span.truncate")).toHaveText(root);
  const divider = page.getByRole("button", { name: "Resize split" });
  await divider.focus();
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(async () =>
      panes.first().evaluate((pane) => pane.getBoundingClientRect().width),
    )
    .toBeGreaterThan(geometry[0]?.w ?? 0);
  await divider.dblclick();

  const threadURL = new URL(`/#/thread/${created.id}`, workspaceURL).href;
  const channelURL = new URL(`/#/channel/${channel.id}`, workspaceURL).href;
  await threadTab.click();
  await expect(page).toHaveURL(threadURL);
  await channelTab.click();
  await expect(page).toHaveURL(channelURL);
  await page.reload();
  await expect(panes).toHaveCount(2);
  await threadTab.click();
  await expect(threadTab).toBeFocused();
  await expect(
    threadTab.locator("xpath=ancestor::fieldset[1]"),
  ).toHaveAttribute("data-focused", "true");
  await expect(page).toHaveURL(threadURL);
  await channelTab.click();
  await expect(page).toHaveURL(channelURL);
  await threadTab.click();
  await expect(page).toHaveURL(threadURL);
  const history = page.locator('[data-slot="history-popover"]');
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(history).toBeVisible();
  await history
    .getByPlaceholder("Search history", { exact: true })
    .fill("nonexistent title");
  await expect(
    history.getByText('No matches for "nonexistent title"'),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(history).toBeHidden();
  await page.keyboard.press("Control+Alt+y");
  await expect(
    history.getByPlaceholder("Search history", { exact: true }),
  ).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(history).toBeHidden();

  await threadTab.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to floating tab" }).click();
  const floating = page.locator('[data-slot="floating-tab-dialog"]');
  await expect(floating.getByText(root, { exact: true }).last()).toBeVisible();
  await expect(panes).toHaveCount(1);
  await page.screenshot({
    animations: "disabled",
    path: info.outputPath("floating.png"),
  });
  await floating
    .getByRole("button", { name: "Open in split view", exact: true })
    .click();
  await expect(panes).toHaveCount(2);
  const paneRow = panes
    .first()
    .getByRole("link", { name: "Open thread details", exact: true })
    .first();
  await paneRow.click({ button: "right" });
  await chooseOpenPlacement(page, "Drawer");
  await expect(page.getByRole("menu")).toHaveCount(0);
  const drawer = page.locator('[data-slot="drawer-tab"]');
  await expect(drawer.getByText(root, { exact: true }).last()).toBeVisible();
  await page.screenshot({
    animations: "disabled",
    path: info.outputPath("drawer.png"),
  });
  await drawer.getByRole("button", { name: "Close", exact: true }).click();
  await paneRow.hover();
  await page.mouse.down();
  await expect(drawer).toBeVisible();
  await page.mouse.up();
  await drawer.getByRole("button", { name: "Close", exact: true }).click();
  await bar.getByRole("button", { name: "New tab" }).click();
  const newTabSearch = page.getByPlaceholder("Search or jump to…");
  await expect(newTabSearch).toBeVisible();
  const recent = page
    .locator('[data-slot="new-tab-screen"]:visible')
    .getByRole("option", { name: root, exact: true })
    .first();
  await recent.click();
  await expect(
    panes.first().getByText(root, { exact: true }).first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(newTabSearch).toBeVisible();
  await page.getByRole("button", { name: "Forward", exact: true }).click();
  await expect(
    panes.first().getByText(root, { exact: true }).first(),
  ).toBeVisible();
  await page.evaluate(() => history.back());
  await expect(newTabSearch).toBeVisible();
  await page.evaluate(() => history.forward());
  await expect(
    panes.first().getByText(root, { exact: true }).first(),
  ).toBeVisible();
  await page.reload();
  await expect(
    panes.first().getByText(root, { exact: true }).first(),
  ).toBeVisible();
  await channelsNav
    .getByRole("button", { name: channel.name, exact: true })
    .click();
  await expect(panes).toHaveCount(2);
  await page.setViewportSize({ width: 1080, height: 1890 });
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: /^Settings(?:\s|$)/ }).click();
  await page.getByRole("button", { name: "Appearance", exact: true }).click();
  await page.getByRole("combobox", { name: "Tab list", exact: true }).click();
  await page.getByRole("option", { name: "Vertical", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-slot="dialog-content"]')).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Tabs", exact: true }),
  ).toBeVisible();
  const top = await panes.first().boundingBox(),
    bottom = await panes.nth(1).boundingBox();
  expect(bottom?.y).toBeGreaterThan(top?.y ?? 0);
  expect(top?.x).toBe(bottom?.x);
  await page.screenshot({
    animations: "disabled",
    path: info.outputPath("portrait-vertical-tabs.png"),
  });
  expect(errors).toEqual([]);
});
