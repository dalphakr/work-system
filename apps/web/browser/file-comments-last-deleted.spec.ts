import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { conversationCommands } from "@work-system/protocol/conversations";
import { git } from "../../local/src/lifetime";
import { test } from "./home-project-fixture";

// 06 FC: deleting the last comment of a file returns its open Drawer to the
// empty state with the composer, and the reader can post again from there.
test("the file comments Drawer returns to empty after its last comment is deleted", async ({
  page,
  project,
  workspaceURL,
  projectFlow: { repository },
}, info) => {
  expect(project.id).toBeTruthy();
  const path = "last comment.md";
  await writeFile(
    join(repository.worktree, path),
    "# Notes\n\nThe review starts on Monday.\n",
  );
  await git(repository.worktree, "add", "--", path);
  await git(repository.worktree, "commit", "-m", `Add ${path}`);
  await git(repository.worktree, "push", repository.bare, "main");

  await page.setViewportSize({ width: 1424, height: 900 });
  await page.goto(
    new URL(`/projects/FLOW/files/${encodeURIComponent(path)}`, workspaceURL)
      .href,
  );
  await page.getByRole("button", { name: /^Comments(?: 0)?$/ }).click();
  const drawer = page.locator('[data-slot="drawer-tab"]');
  const composer = drawer.getByRole("textbox", { name: `Comment on ${path}` });
  const empty = drawer.getByText("No comments yet", { exact: true });
  const notFound = page.getByText(
    "This page doesn't exist or you don't have access.",
  );
  await expect(empty).toBeVisible();

  async function post(body: string) {
    await composer.fill(body);
    const created = page.waitForResponse((r) =>
      r
        .url()
        .endsWith(`/api/commands/${conversationCommands.createThread.name}`),
    );
    await drawer.getByRole("button", { name: "Send", exact: true }).click();
    const response = await created;
    expect(response.status(), await response.text()).toBe(200);
    await expect(drawer.getByText(body, { exact: true })).toBeVisible();
    return conversationCommands.createThread.output.parse(
      await response.json(),
    );
  }

  const first = await post("Who runs the review?");
  await page.screenshot({ path: info.outputPath("01-posted.png") });
  const deleted = await page.request.post(
    new URL(
      `/api/commands/${conversationCommands.deleteThread.name}`,
      workspaceURL,
    ).href,
    { data: { threadId: first.id } },
  );
  expect(deleted.status(), await deleted.text()).toBe(200);
  await expect(empty).toBeVisible();
  await expect(composer).toBeVisible();
  await expect(notFound).toHaveCount(0);
  // The Timeline of the hidden channel may still answer 404 after a poll.
  await page.waitForTimeout(2500);
  await expect(empty).toBeVisible();
  await expect(notFound).toHaveCount(0);
  for (const width of [1424, 710, 480]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(empty).toBeVisible();
    await expect(composer).toBeVisible();
    await page.screenshot({
      path: info.outputPath(`02-last-deleted-${width}.png`),
    });
  }

  await page.setViewportSize({ width: 1424, height: 900 });
  await post("The review moved to Tuesday.");
  await expect(notFound).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("03-posted-again.png") });
});
