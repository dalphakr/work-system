import { expect } from "@playwright/test";
import { issueCommands } from "@work-system/protocol/projects";
import { test } from "./home-project-fixture";

test("a copied Issue address follows the focused frame through back, forward and reload", async ({
  page,
  context,
  workspaceURL,
  project,
}) => {
  const body = "Check the original Issue address";
  const title = "Same-tab navigation";
  const response = await page.request.post(
    `${workspaceURL}/api/commands/${issueCommands.create.name}`,
    { data: { channelId: project.channelId, body, title } },
  );
  expect(response.status()).toBe(200);
  const issue = issueCommands.create.output.parse(await response.json());
  await page.goto(`${workspaceURL}/#/channel/${project.channelId}`);
  const issueLink = page.getByRole("link", { name: title, exact: true });
  const address = await issueLink.getAttribute("href");
  if (!address) throw new Error("The channel did not expose the Issue link");
  expect(new URL(address).hash).toBe(`#/issue/${issue.threadId}`);

  const home = page.getByRole("navigation", { name: "Home", exact: true });
  await home
    .getByText("Project flow", { exact: true })
    .click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "Project settings", exact: true })
    .click();
  const settings = page.locator('[data-slot="project-settings-screen"]');
  await expect(settings).toBeVisible();
  const previous = page.url();
  const tabs = page.locator(".ws-top [data-slot=tab]");
  const tabCount = await tabs.count();
  const frameId = await settings.evaluate((el) =>
    el.closest("[data-frame]")?.getAttribute("data-frame"),
  );
  if (!frameId) throw new Error("Missing settings frame");
  const frame = page.locator(`[data-frame="${frameId}"]`);
  const detail = frame.getByText(body, { exact: true }).first();
  await page.evaluate((href) => location.assign(href), address);
  await expect(detail).toBeVisible();
  await expect(page).toHaveURL(address);
  await expect(tabs).toHaveCount(tabCount);
  const centered = () =>
    expect
      .poll(() => page.evaluate(() => history.state?.workspaceStep))
      .toBe(0);
  await centered();

  // A second visit to this same address must still take only one Back.
  await page.evaluate((href) => location.assign(href), address);
  await page.evaluate(() => history.back());
  await expect(settings).toBeVisible();
  await expect(page).toHaveURL(previous);
  await centered();
  await page.evaluate(() => history.forward());
  await expect(detail).toBeVisible();
  await expect(page).toHaveURL(address);
  await centered();
  await page.reload();
  await expect(detail).toBeVisible();
  await expect(tabs).toHaveCount(tabCount);
  const opened = await context.newPage();
  try {
    await opened.goto(address);
    await expect(opened.getByText(body, { exact: true }).first()).toBeVisible();
    await expect(opened).toHaveURL(address);
  } finally {
    await opened.close();
  }
});
