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
  await page.setViewportSize({ width: 1424, height: 900 });
  await page.goto(workspaceURL);
  const home = page.getByRole("navigation", { name: "Home", exact: true });
  const heading = home.getByText("Project flow", { exact: true });
  const workspace = home.getByText("Workspace", { exact: true });
  await expect(heading).toBeVisible();
  const metrics = (el: Element) => ({
    x: el.getBoundingClientRect().left,
    font: getComputedStyle(el).fontSize,
  });
  const section = await workspace.evaluate(metrics);
  expect(section.font).toBe("12px");
  expect(
    await home.getByText("Projects", { exact: true }).evaluate(metrics),
  ).toEqual(section);
  expect(await heading.evaluate(metrics)).toEqual(section);
  await expect(heading).toHaveCSS("font-weight", "500");
  await expect(heading).toHaveCSS("line-height", "16px");
  const row = home.locator('[data-slot="sidebar-group-label"]').filter({
    has: page.getByText("Project flow", { exact: true }),
  });
  expect(await row.boundingBox()).toMatchObject({
    x: 60,
    width: 236,
    height: 32,
  });
  expect(section.x).toBe(68);
  const more = row.getByRole("button", {
    name: "More actions for Project flow",
  });
  await expect(row.getByRole("button")).toHaveCount(1);
  await expect(more).toHaveCSS("width", "0px");
  await expect(more).toHaveCSS("opacity", "0");
  for (const name of ["Add channel", "Add project"]) {
    expect(
      await home.getByRole("button", { name, exact: true }).boundingBox(),
    ).toMatchObject({ x: 272, width: 20, height: 20 });
  }
  const group = home
    .locator('[data-slot="sidebar-items"]')
    .filter({ has: page.getByText("Project flow", { exact: true }) });
  await expect(
    group.getByRole("button", { name: "Issues", exact: true }),
  ).toBeVisible();
  const general = group.getByRole("button", { name: "general", exact: true });
  await expect(general).toHaveAccessibleDescription("Main channel");
  await expect(general).toHaveText("general");
  await page.screenshot({
    path: info.outputPath("02-Home-project-groups.png"),
    animations: "disabled",
  });
  const tabs = page.locator(".ws-top [data-slot=tab]");
  const addProject = home.getByRole("button", { name: "Add project" });
  await heading.hover();
  await expect(more).toBeVisible();
  expect(await more.boundingBox()).toMatchObject({
    x: 272,
    width: 20,
    height: 20,
  });
  await general.hover();
  await expect(more).toBeHidden();
  await addProject.press("Tab");
  await expect(more).toBeFocused();
  await expect(more).toBeVisible();
  await more.press("Enter");
  const settingsCommand = page.getByRole("menuitem", {
    name: "Project settings",
    exact: true,
  });
  await expect(settingsCommand).toBeVisible();
  const menuItems = () =>
    page.getByRole("menuitem").evaluateAll((items) =>
      items.map((item) => ({
        label: item.textContent?.trim(),
        disabled:
          item.getAttribute("aria-disabled") === "true" ||
          item.hasAttribute("data-disabled"),
      })),
    );
  const actions = await menuItems();
  expect(actions.map(({ label }) => label)).toEqual([
    "Create channel",
    "Browse channels",
    "Open issues",
    "Link local folder",
    "Project settings",
    "Copy link",
  ]);
  await expect(
    page.getByRole("menuitem", { name: "Link local folder" }),
  ).toBeDisabled();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(more).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settingsCommand).toBeHidden();
  await expect(more).toBeFocused();
  const originalUrl = page.url();
  const tabCount = await tabs.count();
  expect(tabCount).toBeGreaterThan(0);
  await addProject.click();
  await page
    .getByRole("menuitem", { name: "New project", exact: true })
    .click();
  const form = page.getByRole("dialog", { name: "New project", exact: true });
  await expectDialogSpacing(form);
  const name = form.getByLabel("Project name", { exact: true });
  const repository = form.getByLabel("Repository name", { exact: true });
  const identifier = form.getByLabel("Identifier", { exact: true });
  const existing = form.getByRole("tab", { name: "Existing repository" });
  const createNew = form.getByRole("tab", { name: "New repository" });
  await expect(form.getByRole("tab")).toHaveText([
    "Existing repository",
    "New repository",
  ]);
  await expect(existing).toHaveAttribute("aria-selected", "true");
  await expect(form.getByRole("radio", { name: /Private/ })).toBeChecked();
  await expect(form.getByPlaceholder("Search repositories")).toBeVisible();
  await expect(repository).toHaveCount(0);
  await page.screenshot({
    path: info.outputPath("01-New-project-existing-repository-default.png"),
    animations: "disabled",
  });
  await createNew.click();
  await expect(createNew).toHaveAttribute("aria-selected", "true");
  await createNew.press("Tab");
  await expect(name).toBeFocused();
  await name.fill("Demo");
  await expect(repository).toHaveValue("Demo");
  await expect(form.getByRole("radio", { name: /Public/ })).toBeChecked();
  await expect(identifier).toHaveValue("DEM");
  await expect(tabs).toHaveCount(tabCount);
  await expect(page).toHaveURL(originalUrl);
  await page.screenshot({
    path: info.outputPath("01-New-project-new-repository.png"),
    animations: "disabled",
  });
  await repository.fill("demo-web");
  await name.fill("Project A");
  await expect(repository).toHaveValue("demo-web");
  await expect(identifier).toHaveValue("PRA");
  await identifier.fill("app");
  await existing.click();
  await expect(form.getByRole("radio", { name: /Private/ })).toBeChecked();
  await expect(name).toHaveValue("Project A");
  await name.fill("Project B");
  await createNew.click();
  await expect(name).toHaveValue("Project B");
  await expect(repository).toHaveValue("demo-web");
  await expect(identifier).toHaveValue("APP");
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
  await expect(settingsCommand).toBeVisible();
  expect(await menuItems()).toEqual(actions);
  await settingsCommand.click();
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
