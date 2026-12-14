import { expect, type Locator, type Page } from "@playwright/test";

export async function resizeSidebarDialog(
  page: Page,
  dialog: Locator,
  width: number,
) {
  await page.setViewportSize({ width, height: 900 });
  const sidebar = page.locator(".ws-side");
  if (width < 1024) {
    await expect(sidebar).toHaveClass(/is-collapsed/);
    await expect(sidebar.locator('[data-slot="menu-list"]')).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Dismiss sidebar" }),
    ).toHaveCount(0);
  } else await expect(sidebar).not.toHaveClass(/is-collapsed/);
  await expect(dialog).toBeVisible();
}
