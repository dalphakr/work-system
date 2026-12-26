import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  expect,
  type Locator,
  type Page,
  type TestInfo,
  test,
} from "@playwright/test";
import { conversationCommands as conversations } from "@work-system/protocol/conversations";
import { invoke } from "../../../tests/e2e/setup-accounts";
import { previewDarkTokens } from "./dark-preview";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";
import { mockPluginDirectory } from "./plugin-install";

const side = (page: Page) => page.locator(".ws-side");
const toggle = (page: Page, expanded: boolean) =>
  side(page).getByRole("button", {
    name: expanded ? "Collapse sidebar" : "Expand sidebar",
    exact: true,
  });

async function drag(page: Page, handle: Locator, dx: number) {
  const box = await handle.boundingBox();
  if (!box) throw Error("Missing resize handle.");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 8 });
  await page.mouse.up();
}

async function frameGeometry(frame: Locator) {
  return frame.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return {
      x,
      y,
      width,
      height,
      id: element.getAttribute("data-pane-id"),
      scroll: element.querySelector('[data-slot="thread-list"]')?.scrollTop,
    };
  });
}

async function expectRailPanel(page: Page, width: number) {
  const sidebar = side(page);
  const rail = sidebar.locator('[data-slot="app-list"]');
  const panel = sidebar.locator('[data-slot="menu-list-area"]');
  await expect(panel).toBeVisible();
  const height = (await page.evaluate(() => window.innerHeight)) - 48;
  expect(await rail.boundingBox()).toEqual({ x: 4, y: 44, width: 52, height });
  expect(await panel.boundingBox()).toEqual({ x: 60, y: 44, width, height });
  expect(
    await panel.locator('[data-slot="menu-header"]').boundingBox(),
  ).toMatchObject({
    x: 60,
    y: 45,
    width,
    height: 52,
  });
  for (const surface of [
    sidebar,
    sidebar.locator('[data-slot="sidebar"]'),
    sidebar.locator('[data-slot="service-menu"]'),
  ]) {
    await expect(surface).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(surface).toHaveCSS("box-shadow", "none");
    await expect(surface).toHaveCSS("overflow", "visible");
  }
  await expect(panel).toHaveCSS(
    "background-color",
    await rail.evaluate((el) => getComputedStyle(el).backgroundColor),
  );
  await expect(panel).toHaveCSS("border-radius", "10px");
  await expect(panel).toHaveCSS("border-right-width", "0px");
  await expect(panel).toHaveCSS("overflow", "hidden");
  await expect(panel).not.toHaveCSS("box-shadow", "none");
  // WebKit can hit a clipped header or list child at a rounded corner.
  // All four points must stay inside the service area's pointer corridor.
  expect(
    await panel.evaluate((el) => {
      const service = el.closest('[data-slot="service-menu"]');
      const { left, right, top, bottom } = el.getBoundingClientRect();
      return [left + 1, right - 1].every((x) =>
        [top + 1, bottom - 1].every((y) =>
          service?.contains(document.elementFromPoint(x, y)),
        ),
      );
    }),
  ).toBe(true);
}

async function expectAppsAlignment(panel: Locator, labelX: 68 | 72) {
  const labels = panel.locator('[data-slot="sidebar-group-label"]');
  const apps = labels.getByText("Apps", { exact: true });
  await expect(apps).toBeVisible();
  expect((await apps.boundingBox())?.x).toBe(labelX);
  // The device fixture may have no included packages.
  const builtIn = labels.getByText("Built-in", { exact: true });
  if (await builtIn.count()) {
    await expect(builtIn).toBeVisible();
    expect((await builtIn.boundingBox())?.x).toBe(labelX);
  }
  const bounds = await panel.boundingBox();
  if (!bounds) throw Error("Missing Custom Apps panel.");
  const plus = panel.getByRole("button", { name: "Add to Apps", exact: true });
  expect(await plus.boundingBox()).toMatchObject({
    x: bounds.x + bounds.width - 28,
    width: 20,
  });
}

async function checkProjectMenu(page: Page, panel: Locator, info: TestInfo) {
  const row = panel.locator('[data-slot="sidebar-group-label"]').filter({
    has: page.getByText("Flow", { exact: true }),
  });
  const name = row.getByText("Flow", { exact: true });
  const badge = row.getByRole("button", { name: "Open FLOW-001" });
  const more = row.getByRole("button", { name: "More actions for Flow" });
  await expect(badge).toBeVisible();
  expect(await row.boundingBox()).toMatchObject({
    x: 64,
    width: 236,
    height: 32,
  });
  const initial = await badge.boundingBox();
  const labelWidth = await name.evaluate(
    (el) => el.getBoundingClientRect().width,
  );
  if (!initial) throw Error("Missing current issue badge.");
  expect(initial.x + initial.width).toBe(296);
  expect(initial.height).toBe(20);
  await expect(more).toHaveCSS("width", "0px");
  await name.hover();
  await expect(more).toBeVisible();
  expect(await more.boundingBox()).toMatchObject({
    x: initial.x - 24,
    width: 20,
    height: 20,
  });
  expect(await name.evaluate((el) => el.getBoundingClientRect().width)).toBe(
    labelWidth - 24,
  );
  expect(await badge.boundingBox()).toEqual(initial);
  await page.mouse.move(58, 230);
  await expect(more).toBeHidden();
  await panel.getByRole("button", { name: "Add project" }).press("Tab");
  await expect(more).toBeFocused();
  await expect(more).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(badge).toBeFocused();
  await expect(more).toBeVisible();
  expect(await badge.boundingBox()).toEqual(initial);
  await page.keyboard.press("Shift+Tab");
  await expect(more).toBeFocused();
  await more.press("Enter");
  const command = page.getByRole("menuitem", { name: "Project settings" });
  await expect(command).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Clear current issue" }),
  ).toBeVisible();
  // A single line with the menu item's vertical padding is 28px.
  await expect(
    page.getByRole("menuitem", { name: "Reveal in Finder", exact: true }),
  ).toHaveCSS("height", "28px");
  const bounds = await command.boundingBox();
  if (!bounds) throw Error("Missing Project settings.");
  const x = bounds.x + bounds.width - 8;
  expect(x).toBeGreaterThan(304);
  await page.mouse.move(x, bounds.y + bounds.height / 2, { steps: 8 });
  await expect(command).toBeVisible();
  await expect(more).toBeVisible();
  expect(await badge.boundingBox()).toEqual(initial);
  await page.screenshot({
    path: info.outputPath("rail-project-menu-portal.png"),
  });
  await page.keyboard.press("Escape");
  await expect(command).toHaveCount(0);
  await expect(more).toBeFocused();
  await expect(panel).toBeVisible();
  await name.click({ button: "right" });
  await expect(command).toBeVisible();
  await command.hover();
  await expect(panel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(command).toHaveCount(0);
  await expect(panel).toBeVisible();
}

async function checkPreviewLayouts(page: Page, info: TestInfo, split: boolean) {
  const sidebar = side(page);
  const home = sidebar.locator('button[data-app-id="home"]');
  const panel = sidebar.locator('[data-slot="menu-list-area"]');
  const bar = page.locator(".ws-floats");
  const geometry = () =>
    page
      .locator(
        '[data-slot="app-list"], [data-slot="app-menu"], .ws-top, .ws-top [data-tab-item], .ws-pane:visible, .ws-floats:visible',
      )
      .evaluateAll((nodes) =>
        nodes.map((node) => node.getBoundingClientRect().toJSON()),
      );
  await toggle(page, true).click();
  await page.mouse.move(1300, 10);
  await expect(toggle(page, false)).toBeVisible();
  await expect(page.locator(".ws-pane:visible")).toHaveCount(split ? 2 : 1);
  for (const showBar of [true, false]) {
    const layout = `${split ? "split" : "ordinary"}-${showBar ? "bar" : "no-bar"}`;
    // Workspaces with tabs always include the toolbar. Exercise the no-bar
    // layout without changing the application or its sidebar sizing.
    const display = await bar.evaluate((el) => el.style.display);
    if (!showBar)
      await bar.evaluate((el) => {
        el.style.display = "none";
      });
    try {
      await expect(bar).toBeVisible({ visible: showBar });
      const before = await geometry();
      await page.screenshot({
        path: info.outputPath(`rail-${layout}-closed.png`),
      });
      await home.hover();
      await expectRailPanel(page, 244);
      expect(await geometry()).toEqual(before);
      await page.mouse.move(58, 70, { steps: 8 });
      await page.mouse.move(58, 230, { steps: 12 });
      await expect(home).toHaveAttribute("aria-expanded", "true");
      await expect(
        panel.getByRole("button", { name: "Open FLOW-001" }),
      ).toBeVisible();
      await page.screenshot({
        path: info.outputPath(`rail-${layout}-gap.png`),
      });
      await page.mouse.move(200, 880, { steps: 15 });
      await expectRailPanel(page, 244);
      expect(
        await panel.evaluate((el) =>
          el.contains(document.elementFromPoint(200, 880)),
        ),
      ).toBe(true);
      expect(await geometry()).toEqual(before);
      await page.screenshot({
        path: info.outputPath(`rail-${layout}-open.png`),
      });
      await info.attach(`rail-${layout}`, {
        body: JSON.stringify({
          before,
          during: await geometry(),
          panel: await panel.boundingBox(),
        }),
        contentType: "application/json",
      });
      if (showBar && !split) await checkProjectMenu(page, panel, info);
      await page.mouse.move(303, 220);
      await expect(panel).toBeVisible();
      await page.mouse.move(305, 220);
      await expect(panel).toHaveCount(0);
      expect(await geometry()).toEqual(before);
    } finally {
      if (!showBar)
        await bar.evaluate((el, value) => {
          el.style.display = value;
        }, display);
    }
  }
  await toggle(page, false).click();
  await expect(toggle(page, true)).toBeVisible();
}

test("P-326 overlays the narrow sidebar without moving the frame and remembers wide resize and collapse", async ({
  browser,
}, info) => {
  await withMixedFixture(
    async ({ a, author, origin, worktree }) => {
      await mkdir(join(worktree, "sidebar-demo"));
      await writeFile(
        join(worktree, "sidebar-demo", "readme.md"),
        "Sidebar nested file.",
      );
      const context = await browser.newContext({
        baseURL: origin,
        viewport: { width: 1023, height: 900 },
        colorScheme: "light",
      });
      try {
        // Send End in the native resize event before React can update the separator.
        await context.addInitScript(() => {
          window.addEventListener(
            "resize",
            () => {
              const root = document.documentElement;
              if (!root?.dataset.testResize || window.innerWidth !== 1500)
                return;
              delete root.dataset.testResize;
              const separator = document.querySelector(".ws-sidebar-resize");
              if (!separator) return;
              const displayedMax = separator.getAttribute("aria-valuemax");
              const handled = !separator.dispatchEvent(
                new KeyboardEvent("keydown", {
                  key: "End",
                  code: "End",
                  bubbles: true,
                  cancelable: true,
                }),
              );
              root.dataset.testResizeResult = JSON.stringify({
                viewport: window.innerWidth,
                displayedMax,
                handled,
              });
            },
            { capture: true },
          );
        });
        const page = await openSession(
          context,
          origin,
          a.state.headers,
          author.discovery,
        );
        const channel = await invoke(
          page.request,
          conversations.createChannel,
          {
            name: "sidebar-demo",
          },
        );
        const thread = "Keep this channel frame open";
        for (let index = 1; index <= 18; index++)
          await invoke(page.request, conversations.createThread, {
            channelId: channel.id,
            body: index === 18 ? thread : `Sidebar demo message ${index}`,
          });
        await page.goto(`/#/channel/${channel.id}`);
        const pane = page.locator(".ws-pane:visible");
        const feed = pane.locator('[data-slot="thread-list"]');
        const edit = pane.locator(
          '[data-slot="composer"] [contenteditable="true"]',
        );
        const backdrop = page.getByRole("button", { name: "Dismiss sidebar" });
        const topTabs = page.locator(".ws-top");
        const privateToggle = pane.getByRole("checkbox", { name: "Private" });
        const send = pane.getByRole("button", { name: "Send", exact: true });
        const keepOpen = side(page).getByRole("button", {
          name: "Keep sidebar open",
          exact: true,
        });
        const apps = side(page).getByRole("navigation", { name: "Apps" });
        await expect(feed.getByText(thread, { exact: true })).toBeVisible();
        await expect(toggle(page, false)).toBeVisible();
        await expect(apps).toBeVisible();
        await expect(
          side(page).locator('[data-slot="menu-list-area"]'),
        ).toHaveCount(0);
        await edit.fill("Local unsent draft");

        const measurements = [];
        for (const width of [480, 710, 800, 1023]) {
          await page.setViewportSize({ width, height: 900 });
          // The last backdrop click can be over a feed row after a resize.
          // Compare both frames with no hover on any row.
          await page.mouse.move(width - 10, 5);
          await feed.evaluate((element) => {
            element.scrollTop = -element.scrollHeight;
          });
          const before = await frameGeometry(pane);
          expect(before.scroll).toBeLessThan(0);
          expect(before.x).toBe(width === 480 ? 0 : 60);
          if (width === 480) await expect(apps).toBeHidden();
          else await expect(apps).toBeVisible();
          await page.screenshot({
            path: info.outputPath(`narrow-closed-${width}.png`),
          });
          const content = { x: width - 100, y: 220, width: 80, height: 180 };
          const originalPixels = await page.screenshot({ clip: content });
          await expect(topTabs).toBeVisible();
          const blockedAction =
            width === 480 ? privateToggle : width === 710 ? send : undefined;
          const blockedTarget = await blockedAction?.boundingBox();
          if (blockedAction) {
            await expect(blockedAction).toBeEnabled();
            if (!blockedTarget) throw Error("Missing covered composer action.");
          }
          await toggle(page, false).click();
          await expect(backdrop).toBeVisible();
          await expect(topTabs).toBeHidden();
          await expect(side(page)).toHaveCSS("border-inline-end-width", "1px");
          await expect(pane.locator('[data-slot="thread-list"]')).toBeVisible();
          const opened = await frameGeometry(pane);
          expect(opened).toEqual(before);
          expect(await page.screenshot({ clip: content })).toEqual(
            originalPixels,
          );
          await expect(edit).toHaveText("Local unsent draft");
          await page.screenshot({
            path: info.outputPath(`narrow-overlay-${width}.png`),
          });
          if (blockedTarget) {
            await page.mouse.click(
              blockedTarget.x + blockedTarget.width / 2,
              blockedTarget.y + blockedTarget.height / 2,
            );
          } else {
            await backdrop.click({ position: { x: width - 20, y: 180 } });
          }
          await expect(toggle(page, false)).toBeFocused();
          await expect(backdrop).toHaveCount(0);
          await expect(topTabs).toBeVisible();
          await expect(privateToggle).not.toBeChecked();
          await expect(edit).toHaveText("Local unsent draft");
          const after = await frameGeometry(pane);
          expect(after).toEqual(before);
          measurements.push({ width, before, opened, after });
        }

        await edit.focus();
        const beforeHover = await frameGeometry(pane);
        for (const dark of [false, true]) {
          await page.mouse.move(1013, 5);
          await previewDarkTokens(page, dark);
          const width = 1023;
          const content = { x: width - 100, y: 220, width: 80, height: 180 };
          const edge = { x: 304, y: 220, width: 3, height: 180 };
          const original = await page.screenshot({ clip: content });
          const beforeEdge = await page.screenshot({ clip: edge });
          await toggle(page, false).hover();
          await expect(keepOpen).toBeVisible();
          await apps.hover();
          await expect(keepOpen).toBeVisible();
          await expect(topTabs).toBeVisible();
          await expect(backdrop).toHaveCSS(
            "background-color",
            "rgba(0, 0, 0, 0)",
          );
          await expectRailPanel(page, 244);
          expect(await page.screenshot({ clip: edge })).not.toEqual(beforeEdge);
          expect(await page.screenshot({ clip: content })).toEqual(original);
          expect(await frameGeometry(pane)).toEqual(beforeHover);
          await expect(edit).toBeFocused();
          await page.screenshot({
            path: info.outputPath(
              `narrow-hover-${dark ? "dark" : "light"}.png`,
            ),
          });
          await page.mouse.move(width - 20, 200);
          await expect(backdrop).toHaveCount(0);
        }
        await previewDarkTokens(page, false);
        await toggle(page, false).hover();
        await keepOpen.click();
        await page.mouse.move(1000, 200);
        await expect(toggle(page, true)).toBeVisible();
        await expect(backdrop).toBeVisible();
        await toggle(page, true).click();
        await expect(backdrop).toHaveCount(0);
        const toggleBox = await toggle(page, false).boundingBox();
        if (!toggleBox) throw Error("Missing sidebar toggle.");
        await page.mouse.move(toggleBox.x + 2, toggleBox.y + 2);
        await expect(toggle(page, false)).toBeVisible();
        await expect(backdrop).toHaveCount(0);
        await page.mouse.move(1000, 200);
        await toggle(page, false).hover();
        await expect(keepOpen).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(toggle(page, false)).toBeFocused();
        await expect(backdrop).toHaveCount(0);

        await page.keyboard.press("Meta+Backslash");
        await expect(toggle(page, true)).toBeFocused();
        await side(page)
          .getByRole("button", { name: "Project Files", exact: true })
          .click();
        await expect(backdrop).toBeVisible();
        const tree = side(page).getByRole("tree");
        const folder = tree.getByRole("treeitem", {
          name: "sidebar-demo",
          exact: true,
        });
        await expect(folder).toHaveAttribute("aria-expanded", "false");
        await folder.click();
        await expect(folder).toHaveAttribute("aria-expanded", "true");
        await expect(backdrop).toBeVisible();
        await tree.locator('[data-tree-path="sidebar-demo/readme.md"]').click();
        await expect(backdrop).toHaveCount(0);
        await expect(page.locator(".ws-top")).toContainText("readme.md");
        await page.keyboard.press("Meta+Backslash");
        await expect(toggle(page, true)).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(toggle(page, false)).toBeFocused();

        await page.keyboard.press("Meta+Shift+KeyI");
        const notifications = side(page).locator(
          '[data-slot="notifications-menu"]',
        );
        await expect(notifications).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(backdrop).toHaveCount(0);
        await toggle(page, false).click();
        await side(page)
          .getByRole("button", { name: "Search", exact: true })
          .click();
        await expect(backdrop).toHaveCount(0);
        await expect(
          page.getByPlaceholder(
            "Search threads, channels, people, and projects",
          ),
        ).toBeVisible();

        await page.setViewportSize({ width: 1024, height: 960 });
        const handle = page.getByRole("separator", { name: "Resize sidebar" });
        await expect(handle).toHaveAttribute("aria-valuenow", "300");
        await expect(side(page)).toHaveCSS("width", "300px");
        await expect(handle).toHaveCSS("cursor", "col-resize");
        const indicator = () =>
          handle.evaluate(
            (node) => getComputedStyle(node, "::after").backgroundColor,
          );
        await page.mouse.move(700, 100);
        expect(await indicator()).toBe("rgba(0, 0, 0, 0)");
        await handle.hover();
        expect(await indicator()).not.toBe("rgba(0, 0, 0, 0)");
        await page.keyboard.press("Tab"); // Move through the actual page, then focus the separator.
        await handle.focus();
        await page.mouse.move(700, 100);
        expect(await indicator()).not.toBe("rgba(0, 0, 0, 0)");
        await handle.press("Home");
        await expect(handle).toHaveAttribute("aria-valuenow", "240");
        await handle.press("End");
        await expect(handle).toHaveAttribute("aria-valuenow", "480");
        await drag(page, handle, -124);
        await expect(handle).toHaveAttribute("aria-valuenow", "356");
        await page.screenshot({
          path: info.outputPath("wide-resized-1024.png"),
        });

        await toggle(page, true).click();
        await page.setViewportSize({ width: 800, height: 900 });
        await toggle(page, false).click();
        await page.reload();
        await expect(toggle(page, false)).toBeVisible();
        await expect(backdrop).toHaveCount(0);
        await page.setViewportSize({ width: 1424, height: 900 });
        await expect(toggle(page, false)).toBeVisible();
        const panel = side(page).locator('[data-slot="menu-list-area"]');
        await apps.locator('[data-app-id="home"]').click();
        await panel
          .getByRole("button", { name: channel.name, exact: true })
          .click();
        await expect(panel).toHaveCount(0);
        await expect(side(page)).toHaveClass(/is-collapsed/);
        await expect(edit).toHaveText("Local unsent draft");
        await page.setViewportSize({ width: 1728, height: 1084 });
        expect(await apps.boundingBox()).toMatchObject({
          x: 4,
          y: 44,
          width: 52,
          height: 1036,
        });
        expect(await frameGeometry(pane)).toMatchObject({ x: 60, y: 44 });
        await page.screenshot({ path: info.outputPath("collapsed-1728.png") });
        await page.setViewportSize({ width: 1424, height: 900 });
        const wideBeforeHover = await frameGeometry(pane);
        expect(wideBeforeHover.x).toBe(60);
        await expect(apps).toBeVisible();
        const rail = await apps.boundingBox();
        expect(rail).toMatchObject({ x: 4, y: 44, width: 52 });
        await page.screenshot({
          path: info.outputPath("wide-collapsed-1424.png"),
        });
        const activeURL = page.url();
        const toolbar = side(page).locator('[data-slot="app-menu"]');
        const toolbarBefore = await toolbar.boundingBox();
        expect(toolbarBefore?.width).toBe(300);
        expect(
          (await topTabs.locator("[data-tab-item]").first().boundingBox())?.x,
        ).toBe(308);
        await edit.focus();
        for (const id of [
          "home",
          "dm",
          "project-files",
          "structured-data",
          "agents",
          "custom-apps",
        ]) {
          const button = apps.locator(`button[data-app-id="${id}"]`);
          await button.hover();
          await expect(button).toHaveAttribute("aria-expanded", "true");
          await expect(panel).toBeVisible();
          expect(await toolbar.boundingBox()).toEqual(toolbarBefore);
          expect(await panel.boundingBox()).toEqual({
            x: 60,
            y: 44,
            width: 300,
            height: 852,
          });
          await expect(apps.locator('[aria-current="page"]')).toHaveAttribute(
            "data-app-id",
            "home",
          );
          await expect(edit).toBeFocused();
          expect(await apps.boundingBox()).toEqual(rail);
          expect(await frameGeometry(pane)).toEqual(wideBeforeHover);
          expect(page.url()).toBe(activeURL);
        }
        await expect(panel.getByText("No plugins added yet")).toBeVisible();
        await expectAppsAlignment(panel, 72);
        await expect(
          panel.getByRole("button", { name: "Browse plugins" }),
        ).toHaveCount(0);
        await expect(
          panel.getByRole("button", { name: "Load from folder" }),
        ).toHaveCount(0);
        const addToApps = panel.getByRole("button", {
          name: "Add to Apps",
          exact: true,
        });
        await expect(addToApps).toBeVisible();
        const add = panel.getByRole("button", {
          name: "Add plugin",
          exact: true,
        });
        await add.hover();
        await expect(add).toBeVisible();
        await expect(
          panel.getByRole("button", { name: "Add plugin" }),
        ).toHaveCount(1);
        await page.screenshot({
          path: info.outputPath("wide-plugins-1424.png"),
        });
        await mockPluginDirectory(page);
        await add.click();
        const installer = page.getByRole("dialog", { name: "Add plugin" });
        await expect(installer).toBeVisible();
        await expect(panel).toHaveCount(0);
        const search = installer.getByRole("textbox", {
          name: "Search plugins or file types",
        });
        await expect(search).toBeFocused();
        const tabs = installer
          .locator('[data-slot="dialog-header"]')
          .getByRole("tablist");
        await expect(tabs).toHaveAttribute("data-variant", "line");
        const browse = tabs.getByRole("tab", {
          name: "Browse plugins",
          exact: true,
        });
        await expect(browse).toHaveAttribute("aria-selected", "true");
        await expect(tabs.getByRole("tab")).toHaveText([
          "Browse plugins",
          "Project folder",
          "Package",
          "MCP server",
        ]);
        const packageTab = tabs.getByRole("tab", { name: "Package" });
        await packageTab.click();
        await expect(packageTab).toHaveAttribute("aria-selected", "true");
        await expect(
          installer.getByRole("button", { name: "Choose file" }),
        ).toBeVisible();
        await browse.click();
        await expect(browse).toHaveAttribute("aria-selected", "true");
        await expect(installer.getByText("No plugins available")).toBeVisible();
        await expect(page.getByRole("dialog")).toHaveCount(1);
        await expect(page.locator('[data-slot="dialog-overlay"]')).toHaveCount(
          1,
        );
        await page.keyboard.press("Escape");
        await expect(installer).toBeHidden();
        const appsButton = apps.locator('[data-app-id="custom-apps"]');
        await expect(appsButton).toBeFocused();
        await appsButton.hover();
        await addToApps.hover();
        await expect(
          page.getByRole("tooltip", { name: "Add to Apps" }),
        ).toBeVisible();
        await addToApps.click();
        await expect(
          page.getByRole("menuitem", { name: "Browse plugins" }),
        ).toHaveCount(0);
        await page
          .getByRole("menuitem", { name: "Add plugin…", exact: true })
          .click();
        await expect(search).toBeFocused();
        await expect(browse).toHaveAttribute("aria-selected", "true");
        await expect(panel).toHaveCount(0);
        await page.keyboard.press("Escape");
        await expect(installer).toBeHidden();
        await expect(appsButton).toBeFocused();
        await page.mouse.move(1300, 200);
        await expect(panel).toHaveCount(0);
        await expect(apps.locator('[data-app-id="home"]')).toHaveAttribute(
          "aria-current",
          "page",
        );
        await expect(edit).toHaveText("Local unsent draft");
        const files = apps.locator('[data-app-id="project-files"]');
        await files.focus();
        await files.press("Enter");
        await expect(panel.getByRole("tree")).toBeVisible();
        await apps.locator('[data-app-id="custom-apps"]').hover();
        await expect(add).toBeVisible();
        await expect(files).toHaveAttribute("aria-current", "page");
        await files.hover();
        await expect(panel.getByRole("tree")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(files).toBeFocused();
        await expect(panel).toHaveCount(0);
        await page.mouse.move(1300, 200);
        await toggle(page, false).hover();
        await expect(keepOpen).toBeVisible();
        await apps.hover();
        await expect(side(page)).toHaveCSS("width", "356px");
        await expectRailPanel(page, 300);
        await expect(handle).toHaveCount(0);
        expect(await frameGeometry(pane)).toEqual(wideBeforeHover);
        await page.screenshot({ path: info.outputPath("wide-hover-1424.png") });
        await page.mouse.move(1300, 200);
        await expect(backdrop).toHaveCount(0);
        await page.reload();
        await expect(toggle(page, false)).toBeVisible();
        await page.mouse.move(1300, 200);
        await toggle(page, false).hover();
        await keepOpen.click();
        await page.mouse.move(1300, 200);
        await expect(backdrop).toHaveCount(0);
        await expect(handle).toHaveAttribute("aria-valuenow", "356");
        await page.reload();
        await expect(side(page)).toHaveCSS("width", "356px");
        await page.screenshot({
          path: info.outputPath("wide-restored-1424.png"),
        });
        await drag(page, handle, -56);
        await expect(handle).toHaveAttribute("aria-valuenow", "300");
        await apps.locator('[data-app-id="custom-apps"]').click();
        await expect(panel.getByText("No plugins added yet")).toBeVisible();
        await expectAppsAlignment(panel, 68);
        await side(page)
          .getByRole("button", { name: "Home", exact: true })
          .click();
        await side(page)
          .getByRole("navigation", { name: "Home", exact: true })
          .getByRole("button", { name: channel.name, exact: true })
          .click();
        await expect(edit).toHaveText("Local unsent draft");

        await checkPreviewLayouts(page, info, false);
        await feed
          .getByRole("link", { name: "Open thread details", exact: true })
          .last()
          .click();
        await expect(pane).toHaveCount(2);
        await checkPreviewLayouts(page, info, true);
        const divider = page.getByRole("button", {
          name: "Resize split",
          exact: true,
        });
        const first = pane.first();
        const widthBefore = (await frameGeometry(first)).width;
        await divider.hover();
        await drag(page, divider, 30);
        await expect
          .poll(async () => (await frameGeometry(first)).width)
          .toBeGreaterThan(widthBefore + 10);
        await page.screenshot({
          path: info.outputPath("wide-existing-split-1424.png"),
        });
        await divider.dblclick();
        await expect
          .poll(async () => (await frameGeometry(first)).width)
          .toBeCloseTo(widthBefore, 0);
        await expect(handle).toHaveAttribute("aria-valuemax", "456");
        await handle.focus();
        await expect(handle).toBeFocused();
        await page.evaluate(() => {
          document.documentElement.dataset.testResize = "armed";
        });
        await page.setViewportSize({ width: 1500, height: 900 });
        await expect(page.locator("html")).toHaveAttribute(
          "data-test-resize-result",
          JSON.stringify({
            viewport: 1500,
            displayedMax: "456",
            handled: true,
          }),
        );
        await expect(handle).toHaveAttribute("aria-valuemax", "480");
        await expect(handle).toHaveAttribute("aria-valuenow", "480");

        // Also keep the actual pointer/keyboard path without holding resize.
        await page.setViewportSize({ width: 1424, height: 900 });
        await expect(handle).toHaveAttribute("aria-valuemax", "456");
        await handle.press("Home");
        await expect(handle).toHaveAttribute("aria-valuenow", "240");
        await page.setViewportSize({ width: 1500, height: 900 });
        await handle.press("End");
        await expect(handle).toHaveAttribute("aria-valuenow", "480");
        await page.setViewportSize({ width: 1280, height: 900 });
        await expect(handle).toHaveAttribute("aria-valuemax", "312");
        await expect(handle).toHaveAttribute("aria-valuenow", "312");
        await drag(page, handle, 150);
        await expect(handle).toHaveAttribute("aria-valuenow", "312");
        const splitAt1280 = await pane.evaluateAll((nodes) =>
          nodes.map((node) => node.getBoundingClientRect().width),
        );
        expect(splitAt1280).toEqual([480, 480]);
        await page.screenshot({
          path: info.outputPath("wide-split-limited-1280.png"),
        });
        await page.setViewportSize({ width: 1500, height: 900 });
        await expect(handle).toHaveAttribute("aria-valuenow", "480");
        await page.setViewportSize({ width: 1280, height: 900 });
        await expect(handle).toHaveAttribute("aria-valuenow", "312");
        await page
          .locator("[data-split-group] button")
          .first()
          .click({ button: "right" });
        await page
          .getByRole("menuitem", { name: "Separate tabs", exact: true })
          .click();
        await expect(pane).toHaveCount(1);
        await expect(handle).toHaveAttribute("aria-valuenow", "480");
        await info.attach("sidebar-geometry", {
          body: JSON.stringify(measurements, null, 2),
          contentType: "application/json",
        });
      } finally {
        await context.close();
      }
    },
    { seedDeviceRows: false, liveEvents: true },
  );
});
