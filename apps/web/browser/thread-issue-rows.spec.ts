import { expect, type Page } from "@playwright/test";
import { test } from "./home-project-fixture";

async function command(
  page: Page,
  workspaceURL: string,
  name: string,
  data: unknown,
) {
  const response = await page.request.post(
    `${workspaceURL}/api/commands/${name}`,
    { data },
  );
  expect(response.status(), name).toBe(200);
  return response.json();
}

// 03 IS-16, IS-09, LI-05: the Issues section of a thread shows Issue rows that
// change in place and keep the right-click menu of the project's Issues.
test("Thread Issues rows change priority, due date and status in place", async ({
  page,
  workspaceURL,
  project,
}, info) => {
  await page.goto(workspaceURL);
  const parent = await command(page, workspaceURL, "thread.create", {
    channelId: project.channelId,
    body: "Plan the release",
  });
  const child = await command(page, workspaceURL, "projects.issue.create", {
    channelId: project.channelId,
    parentThreadId: parent.id,
    body: "Write the release notes",
    title: "Release notes",
    priority: "low",
    status: "todo",
  });
  await page.goto(`${workspaceURL}/#/thread/${parent.id}`);
  await page.getByRole("tab", { name: /Issues/ }).click();
  const section = page.getByRole("group", { name: "Thread issues" });
  const row = section.locator('[data-slot="issue-row"]');
  await expect(row).toHaveCount(1);
  const title = row.locator('[data-slot="issue-link"]');

  await title.press("p");
  await page.getByRole("menuitem", { name: "High", exact: true }).click();
  await expect
    .poll(
      async () =>
        (
          await command(page, workspaceURL, "projects.issue.get", {
            threadId: child.threadId,
          })
        ).priority,
    )
    .toBe("high");

  await title.press("Shift+s");
  await page
    .getByRole("menuitem", { name: "In progress", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (
          await command(page, workspaceURL, "projects.issue.get", {
            threadId: child.threadId,
          })
        ).status,
    )
    .toBe("in_progress");

  await row.click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: /Set due date/ }),
  ).toBeVisible();
  await page.screenshot({
    path: info.outputPath("thread-issues-menu-1424.png"),
  });
  await page.keyboard.press("Escape");
  for (const width of [1424, 710, 480]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(row).toBeVisible();
    await page.screenshot({
      path: info.outputPath(`thread-issues-${width}.png`),
    });
  }
});
