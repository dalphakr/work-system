import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { test } from "../../../tests/e2e/workspace";
import { showWorkspaceSidebar } from "./workspace-sidebar-fixture";

const widths = [1424, 710, 784] as const;

async function menuLabels(page: Page) {
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  const labels = await menu
    .getByRole("menuitem")
    .evaluateAll((items) => items.map((el) => el.textContent?.trim() ?? ""));
  expect(labels.length).toBeGreaterThan(0);
  return labels;
}

async function closeMenu(page: Page) {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
}

const focusVisible = (el: Element) => el.matches(":focus-visible");

test("workspace and account menus follow P-256 and give focus back only after the keyboard", async ({
  workspaceURL,
  page,
  modelProvider,
}, info) => {
  const send = async (command: string, input: Record<string, unknown>) => {
    const response = await page.request.post(
      `${workspaceURL}/api/commands/${command}`,
      { data: input },
    );
    expect(response.status(), command).toBe(200);
  };
  await send("setup.createOwner", {
    workspaceName: "Menu cleanup",
    name: "Owner",
    email: "menus@example.test",
    password: randomUUID(),
  });
  await send("workspace_model.set", {
    baseUrl: modelProvider.url,
    modelId: "integration-model",
    alias: "Fixture",
    apiKey: modelProvider.key,
  });
  await page.goto(workspaceURL);
  const workspaceButton = page.getByRole("button", { name: "Workspace menu" });
  const accountButton = page.getByRole("button", { name: "Account menu" });
  await expect(workspaceButton).toBeVisible();

  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await showWorkspaceSidebar(page);
    await workspaceButton.click();
    const workspaceItems = await menuLabels(page);
    for (const removed of [
      "Workspace models",
      "Project files",
      "Agents",
      "GitHub App",
    ])
      expect(workspaceItems.join("|")).not.toContain(removed);
    await page.waitForTimeout(200);
    await page.screenshot({
      path: info.outputPath(`workspace-menu-${width}.png`),
    });
    await closeMenu(page);
    await accountButton.click();
    const accountItems = await menuLabels(page);
    expect(accountItems.join("|")).not.toContain("GitHub");
    expect(accountItems.join("|")).toContain("Profile");
    await page.waitForTimeout(200);
    await page.screenshot({
      path: info.outputPath(`account-menu-${width}.png`),
    });
    await closeMenu(page);
  }
  await page.setViewportSize({ width: 1424, height: 900 });

  // B1: a pointer choice leaves no focus ring on the trigger.
  await workspaceButton.click();
  await page.getByRole("menuitem", { name: "Members", exact: true }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  expect(await workspaceButton.evaluate(focusVisible)).toBe(false);
  await accountButton.click();
  await page.getByRole("menuitem", { name: "Profile", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  await settings.getByRole("button", { name: "Close" }).first().click();
  await expect(settings).toBeHidden();
  expect(await accountButton.evaluate(focusVisible)).toBe(false);
  // A keyboard close returns focus to the trigger.
  await workspaceButton.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(workspaceButton).toBeFocused();

  // B5: the browser has no desktop permission bridge.
  await accountButton.click();
  await page.getByRole("menuitem", { name: /^Settings(?:\s|$)/ }).click();
  await settings
    .getByRole("button", { name: "Notifications", exact: true })
    .click();
  await expect(
    settings.getByText(
      "Check notification permission in System Settings › Notifications.",
    ),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath("notifications-710.png") });
  await page.keyboard.press("Escape");

  // B3, B4: the AI Models & Agents menu lists Models and Agents without a heading of the same name.
  await page.getByRole("button", { name: "AI Models & Agents" }).click();
  const models = page.getByRole("button", { name: "Models", exact: true });
  await expect(models).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Agents", exact: true }),
  ).toBeVisible();
  await expect(
    page.locator("h2").filter({ hasText: /^(Models|Agents)$/ }),
  ).toHaveCount(0);
  await models.click();
  await expect(
    page.getByRole("button", { name: "Close Models", exact: true }),
  ).toHaveCount(1);
  await page.screenshot({ path: info.outputPath("agents-app-1424.png") });

  // (1) Open workspace settings from New project opens Settings › Workspace › GitHub.
  await page.getByRole("button", { name: "Home" }).first().click();
  await page.getByRole("button", { name: "Add project" }).click();
  await page
    .getByRole("menuitem", { name: "New project", exact: true })
    .click();
  const form = page.getByRole("dialog", { name: "New project", exact: true });
  await form.getByRole("button", { name: "Open workspace settings" }).click();
  await expect(settings).toBeVisible();
  await expect(
    settings.locator('[data-slot="create-github-app"]'),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath("new-project-settings.png") });
  await page.keyboard.press("Escape");

  // (4) Saved and addressed GitHub tabs and the empty Project files tab open nothing.
  for (const address of ["github", "github-workspace", "project-files"]) {
    await page.goto(`${workspaceURL}/#/${address}`);
    await page.reload();
    await expect(workspaceButton).toBeVisible();
    await expect(
      page
        .locator(".ws-top [data-slot=tab]")
        .filter({ hasText: /GitHub|Project files/ }),
    ).toHaveCount(0);
  }
});
