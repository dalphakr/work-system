import { expect } from "@playwright/test";
import { conversationCommands as threads } from "@work-system/protocol/conversations";
import { issueCommands } from "@work-system/protocol/projects";
import { test } from "./home-project-fixture";

test("the same thread tab changes from author to designated issue and back after removal", async ({
  page,
  project,
  workspaceURL,
}, info) => {
  const title = "Inspect the garden bench.";
  async function command<T>(
    definition: { name: string; output: { parse(input: unknown): T } },
    data: Record<string, unknown>,
  ) {
    const response = await page.request.post(
      new URL("/api/commands/" + definition.name, workspaceURL).href,
      { data },
    );
    expect(response.status(), definition.name).toBe(200);
    return definition.output.parse(await response.json());
  }
  const { id: threadId } = await command(threads.createThread, {
    channelId: project.channelId,
    body: title + "\nThe second line stays in the body.",
  });
  await page.goto(workspaceURL + "/#/thread/" + threadId);
  const tab = page.locator(".ws-top .ws-tab");
  const author = tab.getByRole("img", { name: "Project owner", exact: true });
  const icon = tab.locator("svg.lucide-list-todo");
  const pane = page.locator(".ws-pane [data-frame]:visible");
  await expect(author).toBeVisible();
  const frameId = await pane.getAttribute("data-frame");
  expect(frameId).toBeTruthy();
  await expect(tab.locator("span.truncate")).toHaveText(title);
  await page.screenshot({ path: info.outputPath("ordinary.png") });

  const issueTitle = "Prepare a separate Issue summary";
  const issue = await command(issueCommands.attach, {
    threadId,
    title: issueTitle,
  });
  expect(issue.title).toBe(issueTitle);
  expect(issue.identifier).toBe("FLOW-001");
  await expect(icon).toBeVisible();
  await expect(icon).toHaveAttribute("width", "16");
  await expect(author).toHaveCount(0);
  await expect(tab.locator("span.truncate")).toHaveText(title);
  await expect(pane).toHaveAttribute("data-frame", frameId ?? "");
  await page.screenshot({ path: info.outputPath("designated.png") });

  await command(issueCommands.remove, { threadId });
  await expect(author).toBeVisible();
  await expect(icon).toHaveCount(0);
  await expect(tab.locator("span.truncate")).toHaveText(title);
  await expect(pane).toHaveAttribute("data-frame", frameId ?? "");
  await page.screenshot({ path: info.outputPath("removed.png") });

  await command(issueCommands.attach, { threadId });
  await expect(icon).toBeVisible();
  const replies = "**/api/commands/thread.listReplies";
  await page.route(replies, (route) =>
    route.fulfill({
      status: 403,
      json: { error: { code: "forbidden", message: "Permission denied." } },
    }),
  );
  await command(threads.createThread, {
    channelId: project.channelId,
    parentThreadId: threadId,
    body: "Update the current thread",
  });
  await expect(tab.locator("span.truncate")).toHaveText("Thread");
  await expect(icon).toHaveCount(0);
  await expect(author).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("reply-list-denied.png") });

  await page.unroute(replies);
  let allowRead = () => {};
  const read = new Promise<void>((done) => {
    allowRead = done;
  });
  await page.route("**/api/commands/thread.get", async (route) => {
    await read;
    await route.continue();
  });
  try {
    const requested = page.waitForRequest(
      (request) =>
        request.url().endsWith("/api/commands/thread.get") &&
        request.postDataJSON()?.threadId === threadId,
    );
    await page.reload({ waitUntil: "domcontentloaded" });
    await requested;
    await expect(icon).toHaveCount(0);
    await expect(author).toHaveCount(0);
  } finally {
    allowRead();
  }
  await expect(icon).toBeVisible();
  await expect(tab.locator("span.truncate")).toHaveText(title);
  await expect(pane).toHaveAttribute("data-frame", frameId ?? "");
  await info.attach("same-thread-visit", {
    contentType: "application/json",
    body: JSON.stringify({
      threadId,
      frameId,
      title,
      identifier: issue.identifier,
    }),
  });
});
