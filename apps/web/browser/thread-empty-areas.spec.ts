import { expect } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

test("empty channel and thread sections fill the available list", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const channel = await invoke(a.request, c.createChannel, {
      name: "empty-list",
    });
    const page = await a.newPage();
    await page.goto(`/#/channel/${channel.id}`);
    const empty = page.getByText("No threads yet", { exact: true });
    await expect(empty).toBeVisible();
    const channelCentered = await empty.evaluate((el) => {
      const available = el
        .closest('[data-slot="thread-list"]')
        ?.getBoundingClientRect();
      const group = el
        .closest('[data-slot="empty-header"]')
        ?.getBoundingClientRect();
      return (
        available &&
        group &&
        Math.abs(
          available.y + available.height / 2 - group.y - group.height / 2,
        ) < 3
      );
    });
    expect(channelCentered).toBe(true);
    await page.screenshot({ path: info.outputPath("empty-channel.png") });
    const root = await invoke(a.request, c.createThread, {
      body: "Unshared plan",
      channelId: channel.id,
    });
    await page.goto(`/#/thread/${root.id}`);
    const view = page.locator(`[data-conversation-thread="${root.id}"]`);
    await view.getByRole("tab", { name: /Shares/ }).click();
    await expect(
      view.getByText("Not shared yet", { exact: true }),
    ).toBeVisible();
    await page.screenshot({ path: info.outputPath("unshared.png") });
    // The original is public but this share's destination is visible only to A.
    const session = await invoke(a.request, accountCommands.getSession, {});
    await invoke(a.request, c.shareThread, {
      shareId: crypto.randomUUID(),
      threadId: root.id,
      memberId: session.member.id,
    });
    const peer = await b.newPage();
    await peer.goto(`/#/thread/${root.id}`);
    await peer.getByRole("tab", { name: /Shares/ }).click();
    await expect(
      peer.getByText("Shared in channels you can't view.", { exact: true }),
    ).toBeVisible();
    await peer.screenshot({
      path: info.outputPath("hidden-share-destination.png"),
    });
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});
