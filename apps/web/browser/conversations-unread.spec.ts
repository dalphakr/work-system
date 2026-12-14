import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

test("mute keeps channel mentions and keeps ordinary followed replies only in Notifications", async ({
  browser,
  workspaceURL,
  modelProvider,
}) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1440, height: 900 },
    locale: "ko-KR",
    timezoneId: "Asia/Seoul",
  });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const identity = await invoke(owner.request, account.getSession, {});
    const channel = await invoke(owner.request, c.createChannel, {
      name: "Updates",
    });
    await invoke(peer.request, c.joinChannel, { channelId: channel.id });
    const root = await invoke(owner.request, c.createThread, {
      channelId: channel.id,
      body: "Weekly launch discussion",
    });
    await invoke(owner.request, c.follow, { threadId: root.id });

    const page = await owner.newPage();
    await page.goto("/");
    const sidebar = page.getByRole("navigation", { name: "Home", exact: true });
    const channelRow = sidebar
      .locator('[data-slot="sidebar-channel-item"]')
      .filter({
        hasText: channel.name,
      });
    const channelBadge = channelRow.locator('[data-slot="unread-badge"]');
    const threads = sidebar.getByRole("button", { name: /^Threads(?:\s|$)/ });
    const threadsBadge = threads.locator('[data-slot="unread-badge"]');
    const appList = page.locator('[data-slot="app-list"]');
    const shots = process.env.WORK_SYSTEM_FLOW2_SHOTS;
    const capture = async (filename: string) => {
      if (!shots) return;
      await mkdir(shots, { recursive: true });
      await page.screenshot({
        path: join(shots, filename),
        animations: "disabled",
      });
    };
    const mention = `[@Owner](member://${identity.member.id})`;
    const post = (body: string, parentThreadId?: string) =>
      invoke(peer.request, c.createThread, {
        channelId: channel.id,
        parentThreadId,
        body,
      });

    await expect(channelRow).toBeVisible();
    await post("Launch agenda for Friday");
    await expect(channelBadge).toHaveAttribute("aria-label", "1 unread");
    await expect(channelBadge).toHaveClass(/\bbg-secondary\b/);
    const firstMention = await post(
      `${mention} can you check the launch timing?`,
    );
    await expect(channelBadge).toHaveAttribute("aria-label", "2 unread");
    await expect(channelBadge).toHaveClass(/\bbg-primary\b/);
    await expect(
      appList.getByRole("button", { name: "Home, 1 unread", exact: true }),
    ).toBeVisible();
    await capture("683-channel-mention.png");

    await channelRow.click({ button: "right" });
    await page
      .getByRole("menuitem", { name: "Notifications", exact: true })
      .hover();
    const mute = page.getByRole("menuitemradio", { name: /^Mute/ });
    await mute.click();
    await expect
      .poll(
        async () =>
          (await invoke(owner.request, c.getChannel, { channelId: channel.id }))
            .notificationLevel,
      )
      .toBe("muted");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(channelBadge).toHaveAttribute("aria-label", "1 unread");
    await expect(channelBadge).toHaveClass(/\bbg-primary\b/);
    await capture("683-muted-channel-mention.png");

    const notes = await invoke(owner.request, c.notifications, {
      filter: "unread",
    });
    const firstNote = notes.find(
      ({ thread }) => thread?.id === firstMention.id,
    );
    if (!firstNote) throw new Error("Expected the first mention notification");
    await invoke(owner.request, c.readNotes, { ids: [firstNote.id] });
    await post("A new update without any mention");
    const followup = await post("We can finish the review tomorrow", root.id);
    await expect(
      page.getByRole("button", { name: "Notifications, unread", exact: true }),
    ).toBeVisible();
    await expect(
      appList.getByRole("button", { name: "Home", exact: true }),
    ).toBeVisible();
    await expect(channelBadge).toHaveCount(0);
    await expect(threadsBadge).toHaveCount(0);
    await threads.click();
    const threadsScreen = page.locator(
      '[data-slot="feed-screen"][data-kind="threads"]',
    );
    await expect(
      threadsScreen.getByRole("tab", { name: "All", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await threadsScreen.getByRole("tab", { name: /^Unread/ }).click();
    await expect(
      threadsScreen.getByText("You're all caught up", { exact: true }),
    ).toBeVisible();
    await capture("683-muted-home-threads.png");

    const notificationsButton = page.getByRole("button", {
      name: "Notifications, unread",
      exact: true,
    });
    await notificationsButton.click();
    const row = page
      .locator('aside [data-slot="notifications-menu-item"]')
      .filter({ hasText: followup.body });
    await expect(row).toBeVisible();
    await expect(
      appList.getByRole("button", { name: "Home", exact: true }),
    ).toBeVisible();
    await capture("683-muted-follow-notification.png");
    // 05 NT-20: the list replaces the Home menu until the button turns it off.
    await notificationsButton.click();
    await expect(channelRow).toBeVisible();

    await post(`${mention} please confirm the revised plan`, root.id);
    await expect(channelBadge).toHaveAttribute("aria-label", "1 unread");
    await expect(threadsBadge).toHaveAttribute("aria-label", "1 unread");
    await expect(
      appList.getByRole("button", { name: "Home, 1 unread", exact: true }),
    ).toBeVisible();
    const summary = await invoke(owner.request, c.summary, {});
    expect(summary.notifications).toBe(2);
    expect(summary.threads).toBe(1);
  } finally {
    await peer.close();
    await owner.close();
  }
});
