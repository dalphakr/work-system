import { expect } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import {
  captureWidths,
  clickClock,
  expectVisibleAt,
  failRead,
  gate,
} from "./loading-feedback";

test("opening a notification shows its thread while the read receipt is held", async ({
  browser,
  modelProvider,
  workspaceURL,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
    viewport: { width: 1424, height: 900 },
  });
  const markStarted = gate();
  const releaseMark = gate();
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const identity = await invoke(
      member.request,
      accountCommands.getSession,
      {},
    );
    const channel = await invoke(owner.request, c.createChannel, {
      name: "Updates",
    });
    await invoke(member.request, c.joinChannel, { channelId: channel.id });
    const message = "A notification target with its own request";
    const thread = await invoke(owner.request, c.createThread, {
      channelId: channel.id,
      body: `[@${identity.member.name}](member://${identity.member.id}) ${message}`,
    });
    await expect
      .poll(async () => {
        const notes = await invoke(member.request, c.notifications, {
          filter: "all",
        });
        return notes.find((entry) => entry.thread.id === thread.id)?.id;
      })
      .toBeTruthy();
    const notes = await invoke(member.request, c.notifications, {
      filter: "all",
    });
    const target = notes.find((entry) => entry.thread.id === thread.id);
    if (!target) throw Error("The mention notification was not delivered");
    expect(target.read).toBe(false);

    const page = await member.newPage();
    let requests = 0;
    const routePattern = `**/api/commands/${c.readNotes.name}`;
    await page.route(routePattern, async (route) => {
      if (!route.request().postDataJSON()?.ids?.includes(target.id))
        return route.fallback();
      ++requests;
      markStarted.release();
      await releaseMark.wait;
      await route.fulfill(failRead);
    });
    await page.goto("/");
    await page
      .getByRole("button", { name: "Notifications, unread", exact: true })
      .click();
    const item = page
      .locator('[data-slot="notifications-menu-item"]')
      .filter({ hasText: message });
    await clickClock(item.getByRole("button").first());
    await markStarted.wait;

    const body = page
      .locator(`[data-conversation-thread="${thread.id}"]`)
      .getByText(message);
    const visibleWhileHeld = await expectVisibleAt(body);
    await captureWidths(page, info, "notification-body-before-read");
    const tabs = page.locator(".ws-top");
    await tabs
      .locator('button[data-tab-end="true"][aria-label="New tab"]')
      .click();
    await expect(body).toBeHidden();

    const failedResponse = page.waitForResponse((response) =>
      response.url().endsWith(`/api/commands/${c.readNotes.name}`),
    );
    releaseMark.release();
    expect((await failedResponse).status()).toBe(500);
    const failed = await expectVisibleAt(
      page.getByRole("alert").filter({ hasText: "QA request failed." }),
    );
    await expect(body).toBeHidden();
    expect(requests).toBe(1);
    console.log(
      JSON.stringify({ flow: "notification-open", visibleWhileHeld, failed }),
    );
  } finally {
    releaseMark.release();
    await Promise.all([owner.close(), member.close()]);
  }
});

test("notification bulk read shares progress across the menu, list, and shortcut", async ({
  browser,
  modelProvider,
  workspaceURL,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
    viewport: { width: 1424, height: 900 },
  });
  const fail = gate();
  const finish = gate();
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const identity = await invoke(
      member.request,
      accountCommands.getSession,
      {},
    );
    const channel = await invoke(owner.request, c.createChannel, {
      name: "Bulk read reports",
    });
    await invoke(member.request, c.joinChannel, { channelId: channel.id });
    const thread = await invoke(owner.request, c.createThread, {
      channelId: channel.id,
      body: `[@${identity.member.name}](member://${identity.member.id}) Bulk read receipt`,
    });
    const unread = async () =>
      (
        await invoke(member.request, c.notifications, { filter: "unread" })
      ).some((notice) => notice.thread.id === thread.id);
    await expect.poll(unread).toBe(true);

    const page = await member.newPage();
    let requests = 0;
    await page.route(`**/api/commands/${c.readAll.name}`, async (route) => {
      if (++requests === 1) {
        await fail.wait;
        await route.fulfill(failRead);
      } else {
        await finish.wait;
        await route.continue();
      }
    });
    await page.goto("/");
    const bell = page.getByRole("button", {
      name: /^Notifications(, unread)?$/,
    });
    await expect(
      page.getByRole("button", { name: "Notifications, unread", exact: true }),
    ).toBeVisible();
    await bell.click({ button: "right" });
    await clickClock(page.getByRole("menuitem", { name: /Mark all as read/ }));
    const pendingBell = page.locator(
      'button[aria-label^="Notifications"][aria-busy="true"]',
    );
    const first = await expectVisibleAt(pendingBell);
    await bell.click();
    const panel = page.locator('[data-slot="notifications-menu"]');
    const button = panel.getByRole("button", {
      name: "Mark all as read",
      exact: true,
    });
    await expect(button).toBeDisabled();
    await expect(button).toHaveAttribute("aria-busy", "true");
    await page.keyboard.press("Shift+Escape");
    await expect.poll(() => requests).toBe(1);
    expect(await unread()).toBe(true);
    for (const width of [1424, 710, 480]) {
      await page.setViewportSize({ width, height: 900 });
      if (width < 1024) {
        await expect(
          page.locator('[data-sidebar-overlay="true"]'),
        ).toBeVisible();
        const expand = page.getByRole("button", {
          name: "Expand sidebar",
          exact: true,
        });
        if (await expand.isVisible()) await expand.press("Enter");
      }
      if (!(await panel.isVisible())) await bell.click();
      await expect(button).toBeVisible();
      await expect(button).toHaveAttribute("aria-busy", "true");
      await page.screenshot({
        path: info.outputPath(`notification-mark-all-${width}.png`),
        animations: "disabled",
      });
    }
    await page.setViewportSize({ width: 1424, height: 900 });
    await expect(page.locator('[data-sidebar-overlay="true"]')).toBeHidden();
    if (!(await panel.isVisible())) await bell.click();
    await expect(button).toBeVisible();
    fail.release();
    const failed = await expectVisibleAt(
      page.getByRole("alert").filter({ hasText: "QA request failed." }),
    );
    expect(await unread()).toBe(true);
    await clickClock(button);
    const retryFirst = await expectVisibleAt(pendingBell);
    await expect(button).toBeDisabled();
    finish.release();
    const complete = await expectVisibleAt(
      page.getByRole("button", { name: "Notifications", exact: true }),
    );
    await expect(button).toBeEnabled();
    await expect.poll(unread).toBe(false);
    expect(requests).toBe(2);
    console.log(
      JSON.stringify({
        flow: "notification-mark-all",
        first,
        failed,
        retryFirst,
        complete,
      }),
    );
  } finally {
    fail.release();
    finish.release();
    await Promise.all([owner.close(), member.close()]);
  }
});
