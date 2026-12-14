import { expect, type Page } from "@playwright/test";

export async function openPlacementMenu(page: Page) {
  const trigger = page.getByRole("menuitem", { name: "Open in", exact: true });
  await trigger.hover();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  return page.locator('[data-slot$="-sub-content"]:visible');
}

export async function chooseOpenPlacement(
  page: Page,
  label: "New tab" | "Split view" | "Drawer" | "Floating tab",
) {
  const submenu = await openPlacementMenu(page);
  await submenu
    .getByRole("menuitem", { name: new RegExp(`^${label}(?:\\s|$)`) })
    .click();
}
