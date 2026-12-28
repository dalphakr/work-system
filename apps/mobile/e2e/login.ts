import { expect, type Page } from "@playwright/test";
export async function login(
  page: Page,
  origin: string,
  password: string,
  email = "owner@example.test",
) {
  await expect(page.getByText(/Connect to (?:your|a) workspace/)).toBeVisible();
  await page.getByPlaceholder("team.example.com").fill(origin);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("button", { name: /^Threads(?:,|$)/ }),
  ).toBeVisible();
}
