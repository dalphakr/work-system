import { expect, type Locator } from "@playwright/test";
import { test } from "./home-project-fixture";

async function expectDialogSpacing(dialog: Locator) {
  for (const slot of ["dialog-header", "dialog-body", "dialog-footer"]) {
    const section = dialog.locator(`[data-slot="${slot}"]`);
    const padding = await section.evaluate((el) =>
      Number.parseFloat(getComputedStyle(el).paddingLeft),
    );
    expect(padding, slot).toBeGreaterThan(0);
  }
  await expect(dialog.locator('[data-slot="dialog-footer"]')).toHaveCSS(
    "border-top-width",
    "1px",
  );
}

test("Home aligns project groups and opens project dialogs without changing the active tab", async ({
  page,
  workspaceURL,
  project,
}, info) => {
  await page.goto(workspaceURL);
  const home = page.getByRole("navigation", { name: "Home", exact: true });
  const heading = home.getByText("Project flow", { exact: true });
  const workspace = home.getByText("Workspace", { exact: true });
  await expect(heading).toBeVisible();
  const metrics = (el: Element) => ({
    x: el.getBoundingClientRect().left,
    font: getComputedStyle(el).fontSize,
  });
  expect(await heading.evaluate(metrics)).toEqual(
    await workspace.evaluate(metrics),
  );
  const group = home
    .locator('[data-slot="sidebar-items"]')
    .filter({ has: page.getByText("Project flow", { exact: true }) });
  await expect(
    group.getByRole("button", { name: "Issues", exact: true }),
  ).toBeVisible();
  await expect(group.getByRole("button", { name: /general/i })).toBeVisible();
  await page.screenshot({
    path: info.outputPath("02-Home-project-groups.png"),
    animations: "disabled",
  });
  const tabs = page.locator(".ws-top [data-slot=tab]");
  const addProject = home.getByRole("button", { name: "Add project" });
  const originalUrl = page.url();
  const tabCount = await tabs.count();
  expect(tabCount).toBeGreaterThan(0);
  await addProject.click();
  await page
    .getByRole("menuitem", { name: "New project", exact: true })
    .click();
  const form = page.getByRole("dialog", { name: "New project", exact: true });
  await expectDialogSpacing(form);
  await form.getByRole("tab", { name: "New repository" }).click();
  await form.getByLabel("Project name", { exact: true }).fill("Demo");
  await expect(form.getByRole("radio", { name: /Public/ })).toBeChecked();
  await expect(form.getByLabel("Identifier", { exact: true })).toHaveValue(
    /.+/,
  );
  await expect(tabs).toHaveCount(tabCount);
  await expect(page).toHaveURL(originalUrl);
  await page.screenshot({
    path: info.outputPath("01-New-project-new-repository-default.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(form).toBeHidden();
  await expect(tabs).toHaveCount(tabCount);
  await addProject.click();
  await page.getByRole("menuitem", { name: "Browse projects" }).click();
  const browse = page.getByRole("dialog", { name: "Browse projects" });
  await expect(browse.getByText("Joined", { exact: true })).toBeVisible();
  await expect(browse.getByText("Project flow", { exact: true })).toBeVisible();
  await page.screenshot({
    path: info.outputPath("02-Browse-projects-joined.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(browse).toBeHidden();
  await expect(tabs).toHaveCount(tabCount);
  await expect(page).toHaveURL(originalUrl);
  await heading.click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "Project settings", exact: true })
    .click();
  const settings = page.locator('[data-slot="project-settings-screen"]');
  await expect(
    settings.getByRole("button", { name: "Add members" }),
  ).toBeVisible();
  await expect(page).toHaveURL(new RegExp(project.id));
  await page.screenshot({
    path: info.outputPath("02-Home-project-settings.png"),
    animations: "disabled",
  });
  await settings.getByRole("button", { name: "Add members" }).click();
  const addMembers = page.getByRole("dialog", { name: /Add members/ });
  await expect(addMembers).toBeVisible();
  await expectDialogSpacing(addMembers);
  await page.screenshot({
    path: info.outputPath("02-Project-settings-add-members.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(addMembers).toBeHidden();
  await page.getByRole("button", { name: "Workspace menu" }).click();
  await page
    .getByRole("menuitem", { name: "Invite people", exact: true })
    .click();
  const invite = page.getByRole("dialog", { name: "Invite people" });
  await expect(invite.getByLabel("Email", { exact: true })).toBeVisible();
  await expectDialogSpacing(invite);
  await page.screenshot({
    path: info.outputPath("owner-invite.png"),
    animations: "disabled",
  });
});
