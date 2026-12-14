import { expect, type Locator, type Page } from "@playwright/test";

export const warehouseOrdersPath =
  "/data/warehouse/schemas/sales/tables/orders";

export async function addExternalIssueOrder(
  page: Page,
  {
    issueIdentifier,
    id,
    label,
  }: { issueIdentifier: string; id: string; label: string },
  inspect?: (dialog: Locator) => Promise<void>,
) {
  const choose = page.getByRole("button", {
    name: "Choose issue",
    exact: true,
  });
  await expect(choose).toBeVisible();
  await choose.click();
  await page.getByPlaceholder("Search issues").fill(issueIdentifier);
  await page
    .getByRole("group", { name: "Issues", exact: true })
    .getByRole("option")
    .filter({ has: page.getByText(issueIdentifier, { exact: true }) })
    .click();
  await page.getByRole("button", { name: "Insert row", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Insert row into orders" });
  await dialog.getByLabel(/^id /).fill(id);
  await dialog.getByLabel(/^label /).fill(label);
  await inspect?.(dialog);
  await dialog.getByRole("button", { name: "Insert", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(label, { exact: true })).toBeVisible();
}
