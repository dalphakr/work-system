import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { test } from "../../../tests/e2e/workspace";

test("project and channel dialogs close back to the same tab", async ({
  page,
  workspaceURL,
  modelProvider,
}) => {
  const setup = await page.request.post(
    `${workspaceURL}/api/commands/setup.createOwner`,
    {
      data: {
        workspaceName: "Dialog test",
        name: "Owner",
        email: "owner@example.test",
        password: randomUUID(),
      },
    },
  );
  expect(setup.ok()).toBe(true);
  const model = await page.request.post(
    `${workspaceURL}/api/commands/workspace_model.set`,
    {
      data: {
        baseUrl: modelProvider.url,
        modelId: "integration-model",
        alias: "Integration model",
        apiKey: modelProvider.key,
      },
    },
  );
  expect(model.ok()).toBe(true);
  await page.goto(workspaceURL);
  await expect(
    page.getByRole("button", { name: "Workspace menu" }),
  ).toBeVisible();
  const tabs = page.locator('main [data-slot="tab"]');
  const count = await tabs.count();
  expect(count).toBeGreaterThan(0);
  const originalUrl = page.url();
  const add = page.getByRole("button", { name: "Add project", exact: true });
  if (await add.count()) {
    await add.click();
    await page.getByRole("menuitem", { name: "Browse projects" }).click();
  } else {
    await page
      .getByRole("button", { name: "Browse projects", exact: true })
      .click();
  }
  const browse = page.getByRole("dialog", { name: "Browse projects" });
  await expect(browse).toBeVisible();
  await expect(tabs).toHaveCount(count);
  await browse
    .getByRole("button", { name: "New project", exact: true })
    .first()
    .click();
  await expect(page.getByRole("dialog", { name: "New project" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(browse).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(originalUrl);
  await expect(tabs).toHaveCount(count);

  await page.goto(`${workspaceURL}/#/channels`);
  await expect(
    page.getByRole("dialog", { name: "Browse channels" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(tabs).toHaveCount(count);
  await expect(page).toHaveURL(originalUrl);

  // Cold-loading #/channels restores existing tabs and opens the Dialog over them.
  await page.goto("about:blank");
  await page.goto(`${workspaceURL}/#/channels`);
  await expect(
    page.getByRole("dialog", { name: "Browse channels" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(tabs).toHaveCount(count);
  await expect(page).toHaveURL(originalUrl);
});
