import { expect, type Page } from "@playwright/test";

export async function showWorkspaceSidebar(page: Page) {
  const shell = page.locator(".ws-shell");
  const narrow = (page.viewportSize()?.width ?? 1024) < 1024;
  await expect(shell).toBeVisible();
  if (narrow)
    await expect(shell).toHaveAttribute("data-sidebar-overlay", "true");
  else await expect(shell).not.toHaveAttribute("data-sidebar-overlay", "true");

  const sidebar = shell.locator(".ws-side");
  const open = sidebar.getByRole("button", {
    name: /^(Expand sidebar|Keep sidebar open)$/,
  });
  // Keyboard activation keeps the hover preview from changing the setup target.
  if (await open.isVisible()) await open.press("Enter");
  await expect(
    sidebar.getByRole("button", { name: "Collapse sidebar", exact: true }),
  ).toBeVisible();
  return sidebar;
}
