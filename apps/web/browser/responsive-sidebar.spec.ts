import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { conversationCommands as conversations } from "@work-system/protocol/conversations";
import { invoke } from "../../../tests/e2e/setup-accounts";
import { previewDarkTokens } from "./dark-preview";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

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
          // The overlay starts at x=0. Check the shadow just beyond its actual edge.
          const edge = { x: 300, y: 220, width: 3, height: 180 };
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
          await expect(
            side(page).locator('[data-slot="menu-list-area"]'),
          ).not.toHaveCSS("box-shadow", "none");
          expect((await side(page).boundingBox())?.width).toBe(edge.x);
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
          expect(await panel.boundingBox()).toMatchObject({ x: 60, y: 44 });
          await expect(edit).toBeFocused();
          expect(await apps.boundingBox()).toEqual(rail);
          expect(await frameGeometry(pane)).toEqual(wideBeforeHover);
          expect(page.url()).toBe(activeURL);
        }
        const browse = panel.getByRole("button", {
          name: "Browse plugins",
          exact: true,
        });
        const add = panel.getByRole("button", {
          name: "Add plugin",
          exact: true,
        });
        await browse.hover();
        await expect(add).toBeVisible();
        expect((await browse.boundingBox())?.width).toBe(
          (await add.boundingBox())?.width,
        );
        expect((await browse.boundingBox())?.width).toBeGreaterThan(250);
        await page.screenshot({
          path: info.outputPath("wide-plugins-1424.png"),
        });
        await add.click({ position: { x: 250, y: 14 } });
        const installer = page.getByRole("dialog", { name: "Add plugin" });
        await expect(installer).toBeVisible();
        await expect(panel).toHaveCount(0);
        await installer.getByRole("tab", { name: "Package" }).click();
        await page.keyboard.press("Escape");
        await expect(installer).toBeHidden();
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
        await expect(browse).toBeVisible();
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
        await side(page)
          .getByRole("button", { name: "Home", exact: true })
          .click();
        await side(page)
          .getByRole("navigation", { name: "Home", exact: true })
          .getByRole("button", { name: channel.name, exact: true })
          .click();
        await expect(edit).toHaveText("Local unsent draft");

        await feed
          .getByRole("link", { name: "Open thread details", exact: true })
          .last()
          .click();
        await expect(pane).toHaveCount(2);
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
