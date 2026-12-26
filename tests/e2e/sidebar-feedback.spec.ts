import { mkdir } from "node:fs/promises";
import { expect, type Locator } from "@playwright/test";
import { setupAccounts } from "./setup-accounts";
import { test } from "./workspace";

async function bounds(locator: Locator) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  if (!box) throw new Error("Expected a visible element.");
  return box;
}

test("sidebar empty states and Navigation use the available space", async ({
  browser,
  modelProvider,
  workspaceURL,
}, testInfo) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 800 },
  });
  const member = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const page = await owner.newPage();
    await page.addInitScript((origin) => {
      Object.defineProperty(window, "workSystemWorkspaces", {
        value: { origin },
      });
    }, workspaceURL);
    const shot = async (label: string) => {
      const path = testInfo.outputPath(`${label}.png`);
      await mkdir(testInfo.outputDir, { recursive: true });
      await page.screenshot({ path, animations: "disabled" });
      await testInfo.attach(label, { path, contentType: "image/png" });
    };
    await page.goto("/");
    const sidebar = page.locator('[data-slot="sidebar"]');
    const projects = sidebar.locator('[data-slot="no-projects"]');
    const create = projects.getByRole("button", { name: "New project" });
    await expect(create.locator('svg[data-icon="inline-start"]')).toBeVisible();
    const projectSpace = await bounds(projects);
    const projectTitle = await bounds(projects.getByText("No projects yet"));
    const projectButton = await bounds(create);
    expect(
      Math.abs(
        projectSpace.y +
          projectSpace.height / 2 -
          (projectTitle.y + projectButton.y + projectButton.height) / 2,
      ),
    ).toBeLessThan(2);
    await shot("projects-empty");

    await sidebar.getByRole("button", { name: "Workspace menu" }).click();
    const menu = page.getByRole("menu");
    const workspace = menu
      .getByText("Private conversations", { exact: true })
      .first();
    const members = menu.getByRole("menuitem", {
      name: "Members",
      exact: true,
    });
    const workspaces = menu.getByText("Workspaces", { exact: true });
    const workspaceTitle = await bounds(workspace);
    const memberRow = await bounds(members);
    const switchHeading = await bounds(workspaces);
    expect(
      memberRow.y - workspaceTitle.y - workspaceTitle.height,
    ).toBeGreaterThan(8);
    expect(switchHeading.y).toBeGreaterThan(memberRow.y);
    await shot("workspace-menu");
    await page.keyboard.press("Escape");

    await sidebar
      .getByRole("button", { name: "Notifications", exact: true })
      .click();
    const notifications = sidebar.getByRole("region", {
      name: "Notifications",
    });
    await expect(
      notifications.getByRole("button", { name: "Unread 0" }),
    ).toBeVisible();
    await expect(
      notifications.getByRole("heading", { name: "Notifications" }),
    ).toHaveCount(0);
    const notice = await bounds(
      notifications.locator('[data-slot="empty-header"]'),
    );
    const available = await bounds(
      notifications.locator('[data-slot="empty"]'),
    );
    expect(
      Math.abs(
        notice.y + notice.height / 2 - available.y - available.height / 2,
      ),
    ).toBeLessThan(2);
    expect(available.height).toBeGreaterThan(300);
    await shot("notifications-empty");

    await sidebar.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: /^Settings(?:\s|$)/ }).click();
    const settings = page.getByRole("dialog", { name: "Settings" });
    const settingsBody = settings.locator('[data-slot="settings-body"]');
    for (const width of [1424, 960, 800, 710, 480]) {
      await page.setViewportSize({ width, height: 700 });
      await settingsBody.evaluate((element) => {
        element.scrollTop = 0;
      });
      const sidebarMode = settings.getByLabel("Open sidebar items", {
        exact: true,
      });
      await sidebarMode.click({ trial: true });
      const mode = await bounds(sidebarMode);
      const label = await bounds(
        settings.getByText("Open sidebar items", { exact: true }),
      );
      expect(mode.x).toBeGreaterThan(label.x + label.width);
      expect(mode.y).toBeLessThan(label.y + label.height);
      const frames = settings.getByRole("tablist", { name: "Frame" });
      const main = frames.getByRole("tab", { name: "Main frame" });
      const drawer = frames.getByRole("tab", { name: "Drawer" });
      const heading = await bounds(
        settings.getByRole("heading", { name: "Open links and items" }),
      );
      const list = await bounds(frames);
      const panel = await bounds(settings.getByRole("tabpanel"));
      const button = await bounds(settings.locator('[id="main.button"]'));
      const thread = await bounds(settings.locator('[id="main.thread"]'));
      expect(list.height).toBe(32);
      expect(list.y - heading.y - heading.height).toBe(8);
      expect(panel.y - list.y - list.height).toBe(12);
      expect(panel.height).toBe(192);
      expect(button.width).toBe(208);
      expect(thread.y - button.y - button.height).toBe(8);
      await expect(frames).toHaveAttribute("data-variant", "default");
      expect(list.x).toBe(heading.x);
      expect(list.x).toBe(label.x);
      expect(list.x + list.width).toBeCloseTo(button.x + button.width, 0);
      const first = await bounds(main);
      expect(first.height).toBe(26);
      expect(first.y - list.y).toBe(3);
      expect(first.x - list.x).toBe(3);
      const overflows = await frames.evaluate(
        (row) => row.scrollWidth > row.clientWidth,
      );
      expect(overflows).toBe(width === 800 || width === 480);
      // Each label gets the same extra space, regardless of its text width.
      const margins = await frames.getByRole("tab").evaluateAll((tabs) =>
        tabs.flatMap((tab) => {
          const range = document.createRange();
          range.selectNodeContents(tab);
          const text = range.getBoundingClientRect();
          const segment = tab.getBoundingClientRect();
          return [text.left - segment.left, segment.right - text.right];
        }),
      );
      expect(Math.max(...margins) - Math.min(...margins)).toBeLessThan(1);
      const scroll = await settingsBody.evaluate((element) => ({
        hasOverflow: element.scrollHeight > element.clientHeight,
        hasHorizontalOverflow: element.scrollWidth > element.clientWidth,
        inner: [...element.querySelectorAll("*")].filter(
          (child) =>
            getComputedStyle(child).overflowY === "auto" &&
            child.scrollHeight > child.clientHeight,
        ).length,
        style: [
          getComputedStyle(element).scrollbarWidth,
          getComputedStyle(element).scrollbarColor,
        ],
      }));
      expect(scroll.hasOverflow).toBe(false);
      expect(scroll.hasHorizontalOverflow).toBe(false);
      expect(scroll.inner).toBe(0);
      expect(scroll.style[0]).toBe("thin");
      expect(scroll.style[1]).toMatch(/transparent|rgba\(0, 0, 0, 0\)/);
      await shot(`navigation-${width}`);
      const reset = settings.getByRole("button", { name: "Reset to defaults" });
      await expect(reset).toBeInViewport();
      const resetY = (await bounds(reset)).y;
      await main.press("End");
      await expect(drawer).toBeFocused();
      await expect(drawer).toHaveAttribute("aria-selected", "true");
      await expect(drawer).toBeInViewport({ ratio: 1 });
      const last = await bounds(drawer);
      const rightInset = list.x + list.width - last.x - last.width;
      expect(Math.abs(rightInset - 3)).toBeLessThan(1);
      await expect(settings.getByLabel("Long press")).toBeDisabled();
      expect((await bounds(reset)).y).toBe(resetY);
      await drawer.press("Home");
      await expect(main).toBeFocused();
      await expect(main).toHaveAttribute("aria-selected", "true");
      await expect(main).toBeInViewport({ ratio: 1 });
      if (width === 480) {
        const floating = frames.getByRole("tab", { name: "Floating tab" });
        await page.mouse.click(
          list.x + list.width - 10,
          list.y + list.height / 2,
        );
        await expect(floating).toHaveAttribute("aria-selected", "true");
        await expect(floating).toBeInViewport({ ratio: 1 });
        await expect(drawer).toBeInViewport({ ratio: 1 });
        await floating.press("Home");
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowRight");
        const middle = frames.getByRole("tab", { name: "Second split frame" });
        await expect(middle).toBeFocused();
        await expect(middle).toHaveAttribute("aria-selected", "true");
        const segment = await bounds(middle);
        const center = segment.x + segment.width / 2;
        expect(Math.abs(center - list.x - list.width / 2)).toBeLessThan(1);
        await page.keyboard.press("ArrowRight");
        await expect(floating).toBeFocused();
        await expect(floating).toHaveAttribute("aria-selected", "true");
        await expect(drawer).toBeInViewport({ ratio: 1 });
      }
    }
  } finally {
    await owner.close();
    await member.close();
  }
});
