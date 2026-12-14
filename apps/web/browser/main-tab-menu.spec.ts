import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { test } from "../../../tests/e2e/workspace";

test("main tabs and the new tab button expose frame actions, closed history and the list orientation", async ({
  page,
  workspaceURL,
  modelProvider,
}, info) => {
  for (const [name, data] of [
    [
      "setup.createOwner",
      {
        workspaceName: "Tab menu QA",
        name: "Owner",
        email: "owner@example.test",
        password: randomUUID(),
      },
    ],
    [
      "workspace_model.set",
      {
        baseUrl: modelProvider.url,
        modelId: "fixture",
        alias: "Fixture",
        apiKey: modelProvider.key,
      },
    ],
  ] as const) {
    const reply = await page.request.post(
      `${workspaceURL}/api/commands/${name}`,
      { data },
    );
    expect(reply.status(), name).toBe(200);
  }
  await page.goto(workspaceURL);
  const bar = page.locator(".ws-top");
  const tabs = bar.locator(".ws-tab");
  const menu = page.getByRole("menu");
  const item = (name: RegExp) => page.getByRole("menuitem", { name });
  const newTab = bar
    .getByRole("button", { name: "New tab", exact: true })
    .last();
  await newTab.click({ button: "right" });
  await expect(item(/^Reopen closed tab/)).toBeDisabled();
  await page.keyboard.press("Escape");
  const openTabMenu = async (i: number) =>
    tabs.nth(i).getByRole("button").first().click({ button: "right" });
  await openTabMenu(0);
  const close = page.getByRole("menuitem").filter({ hasText: /^Close\s*[⌃⌘]/ });
  for (const disabled of [
    close,
    item(/^Close other tabs$/),
    item(/^Close tabs to the right$/),
  ]) {
    await expect(disabled).toBeDisabled();
    const box = await disabled.boundingBox();
    if (!box) throw Error("Disabled menu item not rendered.");
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(menu).toBeVisible();
    await disabled.focus();
    await expect(disabled).toBeFocused();
    for (const key of ["Enter", "Space"]) {
      await page.keyboard.press(key);
      await expect(menu).toBeVisible();
      await expect(tabs).toHaveCount(1);
    }
  }
  await page.screenshot({ path: info.outputPath("last-tab-menu.png") });
  await item(/^Duplicate$/).click();
  await expect(tabs).toHaveCount(2);
  await expect(menu).toHaveCount(0);
  await page.evaluate(() => location.assign("#/sent"));
  await expect(tabs.nth(1)).toContainText("Sent");
  await newTab.click();
  await page.evaluate(() => location.assign("#/later"));
  await expect(tabs.nth(2)).toContainText("Later");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: workspaceURL,
  });
  await openTabMenu(1);
  await item(/^Copy link/).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(new URL("/#/sent", workspaceURL).href);
  await expect(page).toHaveURL(/#\/later$/);
  const header = page.locator(".ws-pane [data-slot=tab-header]").first();
  await header.click({ button: "right", position: { x: 2, y: 2 } });
  await expect(item(/^Reload/)).toBeVisible();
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
  await item(/^Reload/).click();
  expect(await reloaded).toBe(
    await header.evaluate((el) =>
      el.closest("[data-frame]")?.getAttribute("data-frame"),
    ),
  );
  await openTabMenu(1);
  await item(/^Duplicate$/).click();
  await expect(tabs).toHaveCount(4);
  await expect(tabs.nth(2)).toContainText("Sent");
  await expect(tabs.nth(3)).toContainText("Later");
  await openTabMenu(1);
  await item(/^Close tabs to the right$/).click();
  await expect(tabs).toHaveCount(2);
  await tabs.nth(1).getByRole("button").first().focus();
  await page.keyboard.press("Shift+F10");
  await item(/^Close other tabs$/).click();
  await expect(tabs).toHaveCount(1);
  await expect(tabs.first()).toContainText("Sent");
  await newTab.click({ button: "right" });
  await item(/^Reopen closed tab/).click();
  await expect(tabs).toHaveCount(2);
  await newTab.click({ button: "right" });
  await item(/^Tab list/).hover();
  await page.getByRole("menuitemradio", { name: "Vertical" }).click();
  await expect(bar.locator(".ws-tab")).toHaveCount(0);
  const vertical = page.locator('[data-slot="tab"][data-type="vertical"]');
  await expect(vertical).toHaveCount(2);
  await page.locator('button[aria-label="New tab"]').click({ button: "right" });
  await item(/^Tab list/).hover();
  await expect(
    page.getByRole("menuitemradio", { name: "Vertical" }),
  ).toBeChecked();
  await page.getByRole("menuitemradio", { name: "Horizontal" }).click();
  await expect(tabs).toHaveCount(2);
});
