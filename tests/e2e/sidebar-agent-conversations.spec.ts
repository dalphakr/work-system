import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { expect } from "@playwright/test";
import { setupAccounts } from "./setup-accounts";
import { test } from "./workspace";

test("Models and Agents fill the menu, and private conversations open from their own group", async ({
  browser,
  modelProvider,
  workspaceURL,
}, testInfo) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const page = await owner.newPage();
    const threadId = randomUUID();
    const title = "Review";
    let listed = true;
    await page.addInitScript((baseUrl) => {
      Object.defineProperty(window, "workSystemLocal", {
        value: { discovery: async () => ({ baseUrl, token: "fixture" }) },
      });
    }, workspaceURL);
    await page.route("**/api/commands/local.**", async (route) => {
      switch (new URL(route.request().url()).pathname.split("/").pop()) {
        case "local.agent.list":
          return route.fulfill({
            json: listed
              ? [
                  {
                    id: threadId,
                    body: title,
                    channelId: "private",
                    remote: true,
                  },
                ]
              : [],
          });
        case "local.agent.cachedThread":
          expect(route.request().postDataJSON()).toEqual({ threadId });
          return route.fulfill({
            json: {
              thread: { id: threadId, projectId: null, channelId: "private" },
              messages: [
                {
                  role: "user",
                  content: [{ text: "Cached private conversation" }],
                  metadata: { thread_id: threadId },
                },
              ],
            },
          });
        case "local.agent.pending":
          return route.fulfill({
            json: {
              nativeSync: true,
              ownerId: "fixture",
              serverOrigin: workspaceURL,
              changes: [],
            },
          });
        default:
          return route.fulfill({ json: [] });
      }
    });
    await page.goto("/");
    const sidebar = page.locator('[data-slot="sidebar"]');
    await sidebar.getByRole("button", { name: "AI Models & Agents" }).click();
    const models = sidebar.getByRole("button", { name: "Models", exact: true });
    const agents = sidebar.getByRole("button", { name: "Agents", exact: true });
    const conversation = sidebar.getByRole("button", { name: title });
    // Each row fills its group's content width, and both groups start at the same edge.
    for (const row of [models, agents, conversation]) {
      await expect(row).toBeVisible();
      expect(
        await row.evaluate((element) => {
          const parent = element.parentElement;
          if (!parent) return Number.POSITIVE_INFINITY;
          const style = getComputedStyle(parent);
          const content =
            parent.clientWidth -
            Number.parseFloat(style.paddingLeft) -
            Number.parseFloat(style.paddingRight);
          return Math.abs(element.getBoundingClientRect().width - content);
        }),
      ).toBeLessThan(1);
    }
    const left = async (row: typeof models) =>
      (await row.boundingBox())?.x ?? Number.NaN;
    expect(
      Math.abs((await left(conversation)) - (await left(models))),
    ).toBeLessThan(1);
    const group = sidebar.getByRole("navigation", {
      name: "Agent conversations",
    });
    await expect(group.getByRole("button", { name: title })).toBeVisible();
    await expect(
      group.getByRole("button", { name: "Agents", exact: true }),
    ).toHaveCount(0);
    for (const row of [models, agents]) {
      const size = await row.boundingBox();
      if (!size) throw new Error("Expected a visible management row.");
      await row.click({ position: { x: size.width - 8, y: 12 } });
      await expect(row).toHaveAttribute("aria-current", "page");
    }
    await conversation.click();
    await expect(conversation).toHaveAttribute("aria-current", "page");
    await expect(page.getByText("Cached private conversation")).toBeVisible();
    await mkdir(testInfo.outputDir, { recursive: true });
    const path = testInfo.outputPath("agent-conversations.png");
    await page.screenshot({ path, animations: "disabled" });
    await testInfo.attach("agent-conversations", {
      path,
      contentType: "image/png",
    });
    listed = false;
    await expect(group).toHaveCount(0);
    await expect(agents).toBeVisible();
  } finally {
    await owner.close();
    await member.close();
  }
});
