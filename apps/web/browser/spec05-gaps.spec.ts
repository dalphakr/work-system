import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { previewDarkTokens } from "./dark-preview";
import { chooseOpenPlacement } from "./open-placement-menu";

const shotsDir = process.env.WORK_SYSTEM_SPEC05_SHOTS;

async function capturePage(page: Page, name: string) {
  if (!shotsDir) return;
  await mkdir(shotsDir, { recursive: true });
  await page.screenshot({
    path: join(shotsDir, name),
    animations: "disabled",
  });
}

test("Spec 05 fixes: 1-char search, regular channel thread unread/New, unjoined notification button & toast, Sent first date divider, and DM/Sent overlay headers", async ({
  browser,
  workspaceURL,
  modelProvider,
}) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
  });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const peerIdentity = await invoke(peer.request, account.getSession, {});

    // Setup channels and threads for all checks.
    const updates = await invoke(owner.request, c.createChannel, {
      name: "Updates",
    });
    await invoke(peer.request, c.joinChannel, { channelId: updates.id });
    const announcements = await invoke(peer.request, c.createChannel, {
      name: "Announcements",
    });
    const root = await invoke(owner.request, c.createThread, {
      channelId: updates.id,
      body: "회의 Launch checklist",
    });
    await invoke(owner.request, c.follow, { threadId: root.id });
    await invoke(peer.request, c.createThread, {
      channelId: updates.id,
      parentThreadId: root.id,
      body: "Reply alpha for unread divider",
    });
    await invoke(peer.request, c.createThread, {
      channelId: updates.id,
      parentThreadId: root.id,
      body: "Reply beta follow-up",
    });
    const dm = await invoke(owner.request, c.openDirect, {
      memberId: peerIdentity.member.id,
    });
    await invoke(owner.request, c.createThread, {
      channelId: dm.id,
      body: "Direct message check",
    });
    await invoke(owner.request, c.createThread, {
      channelId: updates.id,
      body: `Open [Peer DM](${workspaceURL}/#/channel/${dm.id})`,
    });

    const page = await owner.newPage();
    const capture = (name: string) => capturePage(page, name);

    // 1) 05 SR-04: single-character search works in Search screen without >=2 char error.
    await test.step("1-char search works in Search screen", async () => {
      await page.goto("/#/search");
      const searchBox = page.getByPlaceholder(
        "Search threads, channels, people, and projects",
      );
      await searchBox.fill("회");
      await searchBox.press("Enter");
      await expect(
        page.getByText("Enter at least two characters to search."),
      ).toHaveCount(0);
      await expect(page.getByText("Launch checklist")).toBeVisible();
      await capture("01-search-1char-1424-light.png");
      await previewDarkTokens(page, true);
      await capture("01-search-1char-1424-dark.png");
      await previewDarkTokens(page, false);
    });

    // 2) CS-09 changes the reply button, not the 05 UR-06 detail divider.
    await test.step("the unread indicator belongs to Reply until detail is read", async () => {
      await page.goto(`/#/channel/${updates.id}`);
      const row = page
        .locator(
          `[data-conversation-channel="${updates.id}"] [data-slot="thread-row"]`,
        )
        .filter({ hasText: "Launch checklist" })
        .first();
      const activity = row.locator('[data-slot="thread-actions"]');
      const reply = activity.getByRole("button", {
        name: "2 replies, unread",
        exact: true,
      });
      const marker = reply.locator(
        '[data-slot="replier-stack"] + [data-slot="unread-replies"]',
      );
      const tooltip = page.getByRole("tooltip", {
        name: "Unread replies",
        exact: true,
      });
      const snapshot = async (name: string) => {
        if (shotsDir) return capture(name);
        await page.screenshot({
          path: test.info().outputPath(name),
          animations: "disabled",
        });
      };
      const layout = () =>
        activity.evaluate((actions) => {
          const button = actions.querySelector(
            'button[aria-label^="2 replies"]',
          );
          const share = actions.querySelector('button[aria-label^="Share,"]');
          if (!button || !share || button.nextElementSibling !== share)
            throw Error("Reply must directly precede Share");
          const { left, right, width, height } = button.getBoundingClientRect();
          const style = getComputedStyle(button);
          return {
            x: left - actions.getBoundingClientRect().left,
            width,
            height,
            gap: share.getBoundingClientRect().left - right,
            weight: style.fontWeight,
            color: style.color,
          };
        });

      await expect(marker).toBeVisible();
      await expect(marker).toHaveAttribute("aria-hidden", "true");
      await expect(marker).toHaveCSS("pointer-events", "none");
      await expect(activity.getByText("New", { exact: true })).toHaveCount(0);
      await expect(row.locator('[data-slot="unread-replies"]')).toHaveCount(1);
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const before = await layout();
      expect(before.gap).toBe(8);
      for (const width of [1424, 710, 480]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(marker).toBeInViewport();
        const placement = await marker.evaluate((mark) => {
          const dot = mark.getBoundingClientRect();
          const graphic = mark.previousElementSibling?.getBoundingClientRect();
          if (!graphic) throw Error("Missing replier stack");
          return {
            width: dot.width,
            height: dot.height,
            right: dot.right - graphic.right,
            top: dot.top - graphic.top,
          };
        });
        expect(placement).toEqual({ width: 6, height: 6, right: 2, top: -2 });
        await row.getByText("회의 Launch checklist", { exact: true }).hover();
        await snapshot(`02-channel-reply-hover-${width}-light.png`);
        await previewDarkTokens(page, true);
        await snapshot(`02-channel-reply-hover-${width}-dark.png`);
        await previewDarkTokens(page, false);
      }
      await page.setViewportSize({ width: 1424, height: 900 });
      await page.mouse.move(1, 1);
      await expect.poll(layout).toEqual(before);
      await reply.hover();
      await expect(tooltip).toBeVisible();
      await expect(reply).toHaveAccessibleDescription("Unread replies");
      await snapshot("02-reply-tooltip-pointer.png");
      await page.mouse.move(1, 1);
      await expect(tooltip).toBeHidden();
      await activity
        .getByRole("button", { name: "Add reaction", exact: true })
        .press("Tab");
      await expect(reply).toBeFocused();
      await expect(tooltip).toBeVisible();
      await expect(reply).toHaveAccessibleDescription("Unread replies");
      await snapshot("02-reply-tooltip-keyboard.png");

      await reply.click();
      await expect(
        page.getByText("Reply alpha for unread divider"),
      ).toBeVisible();
      const divider = page.locator(
        '[data-slot="thread-screen-body"] [aria-label="New"] + span',
      );
      await expect(divider).toBeVisible();
      await expect(divider).toHaveText("New");
      await snapshot("03-thread-detail-new-1424-light.png");
      await previewDarkTokens(page, true);
      await snapshot("03-thread-detail-new-1424-dark.png");
      await previewDarkTokens(page, false);
      const read = activity.getByRole("button", {
        name: "2 replies",
        exact: true,
      });
      await expect(read).toBeVisible();
      await expect(row.locator('[data-slot="unread-replies"]')).toHaveCount(0);
      await expect(read).not.toHaveAttribute("aria-describedby", /.+/);
      await expect.poll(layout).toEqual(before);
      await expect(divider).toHaveText("New");
      await snapshot("03-reply-read-with-detail.png");
    });

    // 3) 05 NS-01: unjoined channel shows disabled notification button with Tooltip,
    // and failure to change notification level shows Sonner toast.
    await test.step("unjoined notification button disabled + failure Sonner toast", async () => {
      await page.goto(`/#/channel/${announcements.id}`);
      const disabledBtn = page.getByRole("button", {
        name: "Join this channel to get notifications",
        exact: true,
      });
      await expect(disabledBtn).toBeVisible();
      await expect(disabledBtn).toBeDisabled();
      await capture("04-unjoined-notify-1424-light.png");

      // A failure identifies the channel whose notification level did not change.
      await page
        .getByRole("button", { name: "Join channel", exact: true })
        .click();
      const room = page.locator(".ws-pane:visible").filter({
        has: page
          .getByRole("navigation", { name: "Breadcrumb" })
          .getByRole("button", { name: "Announcements", exact: true }),
      });
      const levelBtn = room.getByRole("button", {
        name: /^Notifications:/,
      });
      await expect(levelBtn).toBeEnabled();
      await page.route(
        "**/api/commands/channel.setNotificationLevel",
        (route) =>
          route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({
              error: { code: "internal", message: "Simulated failure" },
            }),
          }),
      );
      const levelChange = page.waitForRequest(
        "**/api/commands/channel.setNotificationLevel",
      );
      await levelBtn.click();
      await page.getByRole("menuitemradio", { name: /^All threads/ }).click();
      expect((await levelChange).postDataJSON()).toMatchObject({
        channelId: announcements.id,
        level: "all",
      });
      await expect(
        page.getByText("Couldn't update notifications for # Announcements.", {
          exact: true,
        }),
      ).toBeVisible();
      await capture("05-notify-toast-1424-light.png");
      await page.unroute("**/api/commands/channel.setNotificationLevel");
    });

    // 4) 05 HV-04: Sent groups rows by publish date. The list starts with a row,
    // without a date divider above the first item (P-232 photo 18, #1702), and
    // Sent & DM headers adapt in floating/Drawer placements and widths 1424/710/480.
    await test.step("Sent starts with a row and Sent/DM overlay headers across widths", async () => {
      await page.goto("/#/sent");
      const feedList = page.locator('[data-slot="feed-list"]');
      await expect(feedList).toBeVisible();
      const firstItem = feedList
        .locator('[data-slot="feed-row"],[data-slot="date-divider"]')
        .first();
      await expect(firstItem).toHaveAttribute("data-slot", "feed-row");
      await capture("06-sent-divider-1424-light.png");

      // Open Sent in floating tab via active tab context menu.
      const activeTab = page
        .locator('.ws-top [data-slot="tab"][data-state="active"]')
        .filter({ hasText: "Sent" })
        .first();
      await activeTab.click({ button: "right" });
      await page
        .getByRole("menuitem", { name: /Move to floating tab/i })
        .click();
      const floatingDialog = page.locator('[data-slot="floating-tab-dialog"]');
      await expect(floatingDialog).toBeVisible();
      await expect(
        floatingDialog.locator('[data-frame-header-layout="narrow"]'),
      ).toBeVisible();
      await capture("07-sent-floating-1424-light.png");
      await floatingDialog.getByRole("button", { name: "Close" }).click();

      // Open DM in main, floating, and Drawer across widths 710 and 480 (light & dark).
      await page.goto(`/#/channel/${dm.id}`);
      await expect(page.getByText("Direct message check")).toBeVisible();
      const dmTab = page
        .locator('.ws-top [data-slot="tab"][data-state="active"]')
        .filter({ hasText: "Invited Member" })
        .first();
      await dmTab.click({ button: "right" });
      await page
        .getByRole("menuitem", { name: /Move to floating tab/i })
        .click();
      const dmFloating = page.locator('[data-slot="floating-tab-dialog"]');
      await expect(
        dmFloating.locator('[data-frame-header-layout="narrow"]'),
      ).toBeVisible();
      await expect(
        dmFloating.getByRole("button", { name: "More", exact: true }),
      ).toBeVisible();
      await capture("08-dm-floating-1424-light.png");
      await dmFloating.getByRole("button", { name: "Close" }).click();

      // Switch to 710 width and open DM in main and Drawer.
      await page.setViewportSize({ width: 710, height: 900 });
      await page.goto(`/#/channel/${dm.id}`);
      await expect(page.getByText("Direct message check")).toBeVisible();
      await capture("09-dm-710-light.png");
      await previewDarkTokens(page, true);
      await capture("09-dm-710-dark.png");
      await previewDarkTokens(page, false);

      // Open DM in Drawer via right-click on the person result in Search -> People.
      await page.goto("/#/search");
      const box = page.getByPlaceholder(
        "Search threads, channels, people, and projects",
      );
      await box.fill("Invited");
      await box.press("Enter");
      await page.getByRole("tab", { name: /^People/ }).click();
      const personRow = page
        .locator('[data-slot="search-person-result"]')
        .filter({ hasText: "Invited Member" })
        .first();
      await expect(personRow).toBeVisible();
      await personRow.click({ button: "right" });
      await chooseOpenPlacement(page, "Drawer");
      const drawer = page.locator('[data-slot="drawer-tab"]');
      await expect(drawer).toBeVisible();
      await expect(
        drawer.locator('[data-frame-header-layout="drawer"]'),
      ).toBeVisible();
      await expect(
        drawer.getByRole("button", { name: "More", exact: true }),
      ).toBeVisible();
      await capture("10-dm-drawer-710-light.png");
      await previewDarkTokens(page, true);
      await capture("10-dm-drawer-710-dark.png");
      await previewDarkTokens(page, false);

      // 480 width light & dark on Sent and DM.
      await page.setViewportSize({ width: 480, height: 900 });
      await page.goto("/#/sent");
      await expect(
        page.locator('[data-slot="feed-list"] [data-slot="feed-row"]').first(),
      ).toBeVisible();
      await capture("11-sent-480-light.png");
      await previewDarkTokens(page, true);
      await capture("11-sent-480-dark.png");
      await previewDarkTokens(page, false);
    });
  } finally {
    await owner.close();
    await peer.close();
  }
});
