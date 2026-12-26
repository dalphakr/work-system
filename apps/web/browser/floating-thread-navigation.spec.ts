import { expect, type Page } from "@playwright/test";
import { settingsCommands } from "@work-system/protocol/account-settings";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

async function openPreferences(page: Page) {
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: /^Settings(?:\s|$)/ }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("tab", { name: "Floating tab" }).click();
  return settings.locator('select[id="floating.thread"]');
}

test("floating Replies use the thread preference and a reference to the same reply uses the link preference", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const author = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(author.request, member.request, modelProvider);
    const channel = await invoke(author.request, c.createChannel, {
      name: "planning",
    });
    await invoke(member.request, c.joinChannel, { channelId: channel.id });
    const root = await invoke(author.request, c.createThread, {
      channelId: channel.id,
      body: "Planning discussion",
    });
    const reply = await invoke(author.request, c.createThread, {
      parentThreadId: root.id,
      body: "Review the figures",
    });
    await invoke(author.request, c.createThread, {
      parentThreadId: root.id,
      body: `Reference: [Review the figures](thread://${reply.id})`,
    });
    await invoke(member.request, settingsCommands.preferences, {
      navigation: { "floating.thread": "split" },
    });

    for (const context of [author, member]) {
      const savedSplit = context === member;
      const page = await context.newPage();
      await page.goto("/#/sent");
      const preference = await openPreferences(page);
      await expect(preference).toHaveValue(savedSplit ? "split" : "inPlace");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "New floating tab" }).click();
      const parentURL = `#/thread/${root.id}`;
      await page.evaluate((url) => location.assign(url), parentURL);
      const floating = page.locator(
        '[data-slot="floating-tab-dialog"]:visible',
      );
      const post = '[data-slot="root-post"]';
      const rows = floating.locator('[data-slot="thread-row"]');
      const main = page.locator(".ws-pane:visible");
      const tabs = page.locator(".ws-top [data-tab-item]");
      const initialTabs = await tabs.count();
      await rows
        .filter({ hasText: reply.body, hasNotText: "Reference:" })
        .getByRole("link", { name: "Open thread details" })
        .click();
      await expect(tabs).toHaveCount(initialTabs);
      if (savedSplit) {
        await expect(main).toHaveCount(2);
        await expect(main.last().locator(post)).toContainText(reply.body);
        await expect(floating.locator(post)).toContainText(root.body);
        const thread = await openPreferences(page);
        await page.getByRole("button", { name: "Reset to defaults" }).click();
        await expect(thread).toHaveValue("inPlace");
      } else {
        await expect(main).toHaveCount(1);
        await expect(floating.locator(post)).toContainText(reply.body);
        await page.screenshot({
          path: info.outputPath("reply-in-floating-tab.png"),
        });
        await page.evaluate((url) => location.assign(url), parentURL);
        await rows
          .filter({ hasText: "Reference:" })
          .getByRole("button")
          .filter({ hasText: reply.body })
          .click();
        await expect(tabs).toHaveCount(initialTabs);
        await expect(main).toHaveCount(1);
        const drawer = floating.locator('[data-slot="drawer-tab"]');
        await expect(drawer.locator(post)).toContainText(reply.body);
        await expect(floating.locator(post).first()).toContainText(root.body);
        await expect(main.locator(post)).toHaveCount(0);
        await page.screenshot({
          path: info.outputPath("reply-link-in-floating-drawer.png"),
        });
      }
    }
  } finally {
    await Promise.all([author.close(), member.close()]);
  }
});
