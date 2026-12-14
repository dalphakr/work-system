import { expect } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

// 01 I-10, 07 PW-07: Add app… in the composer's attach menu opens the same app menu as
// typing $ at the caret, so a reader can attach a plugin item without knowing the trigger.
test("Add app in the attach menu opens the app menu at the caret", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const channel = await invoke(a.request, c.createChannel, {
      name: "apps",
    });
    const page = await a.newPage();
    // Three enabled apps so the menu shows a list of rows.
    await page.route("**/api/commands/plugin.list", async (route) => {
      const plugins = ["Figma", "Linear", "Notion"].map((displayName) => ({
        id: crypto.randomUUID(),
        activeReleaseId: crypto.randomUUID(),
        latestReleaseId: crypto.randomUUID(),
        status: "enabled",
        addedBy: null,
        source: "included",
        canManage: false,
        builtIn: false,
        updateAvailable: false,
        name: displayName.toLowerCase(),
        displayName,
        description: `Mention ${displayName} items`,
        version: "1.0.0",
        icon: null,
        fileTypes: [],
        menu: [],
        entrypoints: [],
        runOn: null,
        envKeys: [],
        skillCount: 0,
        csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
      }));
      await route.fulfill({ json: { plugins } });
    });
    // Windows 1014 and 784 give the tab 710 and 480.
    for (const width of [1424, 1014, 784]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/#/channel/${channel.id}`);
      const field = page.getByRole("textbox", { name: /Message/ });
      await expect(field).toBeVisible();
      await field.click();
      await page.keyboard.type("Look at");

      await page.getByRole("button", { name: "Attach" }).click();
      const addApp = page.getByRole("menuitem", { name: "Add app…" });
      await expect(addApp).toBeVisible();
      await page.screenshot({
        path: info.outputPath(`attach-menu-${width}.png`),
      });
      await addApp.click();
      const menu = page.locator('[cmdk-root][data-slot="app-menu"]');
      await expect(menu).toBeVisible();
      await expect(menu.getByText("Notion", { exact: true })).toBeVisible();
      await expect(field).toHaveText("Look at $");
      await expect(field).toBeFocused();
      // Above the caret and inside the window, like the mention popup.
      const caret = await field.boundingBox();
      const box = await menu.boundingBox();
      if (!caret || !box) throw Error("Missing bounding box.");
      expect(box.y + box.height).toBeLessThanOrEqual(caret.y + caret.height);
      expect(box.x).toBeGreaterThanOrEqual(8);
      expect(box.x + box.width).toBeLessThanOrEqual(width - 8);
      await page.screenshot({ path: info.outputPath(`add-app-${width}.png`) });

      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
    }
  } finally {
    await a.close();
    await b.close();
  }
});
