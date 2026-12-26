import { expect } from "@playwright/test";
import { setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

test("narrow Settings keeps the current detail across Back and resize and moves focus with the visible panel", async ({
  browser,
  playwright,
  workspaceURL,
  modelProvider,
}) => {
  const owner = await playwright.request.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 710, height: 900 },
  });
  try {
    await setupAccounts(owner, member.request, modelProvider);
    const page = await member.newPage();
    await page.goto("/");
    const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
    const back = dialog.getByRole("button", { name: "Back to Settings" });
    const close = dialog.getByRole("button", { name: "Close", exact: true });
    const nav = dialog.getByRole("navigation", { name: "Settings" });
    const row = nav.getByRole("button", { name: "Profile", exact: true });
    const signIn = nav.getByRole("button", { name: "Sign-in", exact: true });
    const profile = dialog.getByRole("region", {
      name: "Profile",
      exact: true,
    });
    const heading = profile.getByRole("heading", { name: "Profile" });
    const group = profile.getByText("Account", { exact: true });
    const name = profile.getByRole("textbox", { name: "Name", exact: true });
    const openProfile = async () => {
      await page.getByRole("button", { name: "Account menu" }).click();
      await page
        .getByRole("menuitem", { name: "Profile", exact: true })
        .click();
      await expect(profile).toBeFocused();
      await expect(back).toBeVisible();
      await expect(nav).toBeHidden();
    };

    await openProfile();
    await expect(back).toHaveText("Settings");
    await expect(group).toBeVisible();
    await expect(group).toHaveCSS("font-size", "12px");
    await expect(heading).toHaveCSS("font-size", "16px");
    await expect(heading).toHaveCSS("line-height", "24px");
    await expect(dialog.getByRole("combobox", { name: "Section" })).toHaveCount(
      0,
    );
    await name.fill("Unsaved name");
    const original = await name.evaluateHandle((input) => input);
    // Shorten the viewport so the real Profile form scrolls.
    await page.setViewportSize({ width: 480, height: 200 });
    const body = dialog.locator('[data-slot="settings-body"]');
    const scroll = await body.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
      return node.scrollTop;
    });
    expect(scroll).toBeGreaterThan(0);
    await back.click();
    await expect(profile).toBeHidden();
    await expect(row).toBeFocused();
    await expect(row).toHaveAttribute("aria-current", "page");
    await expect(
      nav.getByRole("button", {
        name: /^(General|Server|Archived databases)$/,
      }),
    ).toHaveCount(0);
    await expect(nav.getByRole("button", { name: "GitHub" })).toHaveCount(2);
    await row.click();
    await expect(profile).toBeFocused();
    await expect(name).toHaveValue("Unsaved name");
    await expect(body).toHaveJSProperty("scrollTop", scroll);

    await page.setViewportSize({ width: 710, height: 900 });
    await back.click();
    await expect(row).toBeFocused();
    await page.setViewportSize({ width: 1180, height: 900 });
    await expect(row).toBeVisible();
    await expect(back).toBeHidden();
    await expect(group).toBeHidden();
    await expect(heading).toHaveCSS("font-size", "18px");
    await expect(name).toHaveValue("Unsaved name");
    await name.focus();
    await page.setViewportSize({ width: 480, height: 900 });
    await expect(back).toBeVisible();
    await expect(name).toBeFocused();
    await page.setViewportSize({ width: 1180, height: 900 });
    await expect(nav).toBeVisible();
    await expect(name).toBeFocused();
    await signIn.focus();
    await expect(signIn).toBeFocused();
    await page.setViewportSize({ width: 710, height: 900 });
    await expect(nav).toBeHidden();
    await expect(profile).toBeFocused();
    await expect(name).toHaveValue("Unsaved name");
    expect(
      await name.evaluate((input, first) => input === first, original),
    ).toBe(true);
    await original.dispose();

    await page.keyboard.press("Tab");
    await expect(back).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(row).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(signIn).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(row).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(signIn).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("region", { name: "Sign-in" })).toBeFocused();
    await expect(
      dialog.getByRole("heading", { name: "Sign-in" }),
    ).toBeVisible();
    await back.click();
    await expect(signIn).toBeFocused();
    await nav.getByRole("button", { name: "Appearance" }).click();
    const appearance = dialog.getByRole("region", { name: "Appearance" });
    await expect(appearance).toBeFocused();
    await expect(
      appearance.getByText("Preferences", { exact: true }),
    ).toBeVisible();
    await expect(
      appearance.getByRole("heading", { name: "Appearance", exact: true }),
    ).toBeVisible();
    await back.click();
    const lastRow = nav.getByRole("button", { name: "About", exact: true });
    await lastRow.focus();
    await page.keyboard.press("Tab");
    await expect(close).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(lastRow).toBeFocused();
    await close.click();
    await expect(dialog).toBeHidden();
    await openProfile();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  } finally {
    await Promise.all([member.close(), owner.dispose()]);
  }
});
