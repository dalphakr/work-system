import { expect } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

// 01 T-09: feeds and reply lists show 20 lines of a longer body with Show more,
// which opens the whole body in place. A thread's root always shows all of it.
test("long bodies fold behind Show more in feeds and reply lists", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const channel = await invoke(a.request, c.createChannel, {
      name: "long-posts",
    });
    const longBody = (label: string) =>
      Array.from(
        { length: 30 },
        (_, index) => `${label} line ${index + 1}`,
      ).join("\n\n");
    const root = await invoke(a.request, c.createThread, {
      body: longBody("Root"),
      channelId: channel.id,
    });
    await invoke(a.request, c.createThread, {
      body: "A short thread",
      channelId: channel.id,
    });
    await invoke(a.request, c.createThread, {
      body: longBody("Reply"),
      channelId: channel.id,
      parentThreadId: root.id,
    });
    await invoke(b.request, c.joinChannel, { channelId: channel.id });

    const page = await b.newPage();
    await page.goto(`/#/channel/${channel.id}`);
    const rootRow = page
      .locator('[data-slot="thread-row"]')
      .filter({ hasText: "Root line 1" });
    const showMore = rootRow.getByRole("button", { name: "Show more" });
    await expect(showMore).toBeVisible();
    await expect(
      page
        .locator('[data-slot="thread-row"]')
        .filter({ hasText: "A short thread" })
        .getByRole("button", { name: "Show more" }),
    ).toHaveCount(0);
    // 20 lines of 1.25rem fit inside the clip; line 30 sits below it.
    const clip = rootRow
      .locator('[data-slot="thread-row-folded-body"] > div')
      .first();
    expect((await clip.boundingBox())?.height).toBeLessThanOrEqual(400);
    await expect(rootRow.getByText("Root line 30")).not.toBeInViewport();
    await rootRow.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("feed-folded-1728.png") });
    await page.setViewportSize({ width: 784, height: 900 });
    await rootRow.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("feed-folded-784.png") });
    await page.setViewportSize({ width: 1728, height: 1084 });

    await showMore.click();
    await expect(showMore).toBeHidden();
    expect((await clip.boundingBox())?.height).toBeGreaterThan(400);
    await rootRow.getByText("Root line 30").scrollIntoViewIfNeeded();
    await expect(rootRow.getByText("Root line 30")).toBeInViewport();
    expect(page.url()).toContain(`/channel/${channel.id}`);

    await page.goto(`/#/thread/${root.id}`);
    await expect(page.getByText("Root line 30")).toBeAttached();
    const reply = page
      .locator('[data-slot="thread-row"]')
      .filter({ hasText: "Reply line 1" });
    await expect(
      reply.getByRole("button", { name: "Show more" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Show more" })).toHaveCount(
      1,
    );
    await reply.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("reply-folded-1728.png") });
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});
