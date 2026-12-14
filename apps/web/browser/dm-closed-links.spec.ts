import { expect } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { chooseOpenPlacement } from "./open-placement-menu";

// 06 DM: visiting a DM opens it in my list again, whichever link reached it.
test("a closed DM comes back to my list when a channel link opens it", async ({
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
    const room = await invoke(owner.request, c.openDirect, {
      memberId: peerIdentity.member.id,
    });
    await invoke(owner.request, c.createThread, {
      channelId: room.id,
      body: "Venue budget notes",
    });
    await invoke(owner.request, c.closeDirect, { channelId: room.id });

    const page = await owner.newPage();
    const menu = page.getByRole("navigation", {
      name: "Direct messages",
      exact: true,
    });
    const rows = menu.locator('[data-slot="dm-menu-item"]');
    const dmRow = rows.filter({ hasText: "Invited Member" });
    const showDirectMessages = async () => {
      const app = page.getByRole("button", { name: "DM", exact: true });
      await expect(app).toBeVisible();
      // A reload keeps the DM app selected.
      if (!(await menu.isVisible())) await app.click();
      // The list has loaded once the self chat row is there.
      await expect(rows.filter({ hasText: "Owner (you)" })).toBeVisible();
    };

    // The channel link on a search result.
    await page.goto("/");
    await showDirectMessages();
    await expect(dmRow).toHaveCount(0);
    await page
      .locator("aside")
      .getByRole("button", { name: "Search", exact: true })
      .click();
    await page
      .getByPlaceholder("Search threads, channels, people, and projects")
      .fill("Venue budget");
    await page.locator("[data-slot=feed-row-location] button").first().click();
    await expect(dmRow).toHaveCount(1);

    // An address link, as copied links open it, while the window last showed
    // the same DM.
    const tabs = page.locator(".ws-top [data-slot=tab]");
    await invoke(owner.request, c.closeDirect, { channelId: room.id });
    await expect(dmRow).toHaveCount(0);
    await page.goto("about:blank");
    await page.goto(`/#/channel/${room.id}`);
    await showDirectMessages();
    await expect(dmRow).toHaveCount(1);
    await expect(
      page.locator(".ws-top [data-slot=tab][data-state=active]"),
    ).toContainText("Invited Member");

    // Show it in the right pane next to the search, and focus the search.
    await tabs.filter({ hasText: "Search: Venue budget" }).click();
    await dmRow.click({ button: "right" });
    await chooseOpenPlacement(page, "Split view");
    const panes = page.locator(".ws-panes [data-frame]:visible");
    await expect(panes).toHaveCount(2);
    await expect(
      panes.nth(1).getByRole("button", { name: "Search", exact: true }),
    ).toBeVisible();
    await panes
      .nth(0)
      .getByPlaceholder("Search threads, channels, people, and projects")
      .click();
    const openTabs = await tabs.count();

    // Closing it from the list while it stays on screen sticks.
    await dmRow.click({ button: "right" });
    await page
      .getByRole("menuitem", { name: "Close conversation", exact: true })
      .click();
    await expect(dmRow).toHaveCount(0);
    await page.waitForTimeout(1000);
    await expect(dmRow).toHaveCount(0);
    const listed = await invoke(owner.request, c.listDirect, {});
    expect(listed.map((row) => row.id)).not.toContain(room.id);

    // Reopening the app shows the same panes again, which is no new visit.
    await page.reload();
    await showDirectMessages();
    await expect(panes).toHaveCount(2);
    await expect(
      panes.nth(1).getByRole("button", { name: "Search", exact: true }),
    ).toBeVisible();
    await page.waitForTimeout(1000);
    await expect(dmRow).toHaveCount(0);

    // History focuses the pane that still shows it, which is a visit.
    await page.keyboard.press("Control+Alt+y");
    const history = page.getByRole("dialog", { name: "History" });
    await expect(history).toBeVisible();
    await history
      .getByRole("button", { name: "Invited Member", exact: true })
      .first()
      .click();
    await expect(tabs).toHaveCount(openTabs);
    await expect(panes).toHaveCount(2);
    await expect(dmRow).toHaveCount(1);

    // Closing it while its own pane is focused sticks as well.
    await dmRow.click({ button: "right" });
    await page
      .getByRole("menuitem", { name: "Close conversation", exact: true })
      .click();
    await expect(dmRow).toHaveCount(0);
    await page.waitForTimeout(1000);
    await expect(dmRow).toHaveCount(0);

    // The History dialog gave keyboard focus back to the search pane. Focus
    // the DM pane itself, close the DM elsewhere, and choose it again from
    // History while that pane keeps focus.
    await panes.nth(1).getByRole("textbox").first().click();
    await expect(dmRow).toHaveCount(1);
    await invoke(owner.request, c.closeDirect, { channelId: room.id });
    await expect(dmRow).toHaveCount(0);
    await page.waitForTimeout(1000);
    await expect(dmRow).toHaveCount(0);
    await page.keyboard.press("Control+Alt+y");
    await expect(history).toBeVisible();
    await history
      .getByRole("button", { name: "Invited Member", exact: true })
      .first()
      .click();
    await expect(tabs).toHaveCount(openTabs);
    await expect(dmRow).toHaveCount(1);

    // An address link in a window with no saved layout.
    await invoke(owner.request, c.closeDirect, { channelId: room.id });
    await page.evaluate(() => localStorage.clear());
    await page.goto("about:blank");
    await page.goto(`/#/channel/${room.id}`);
    await showDirectMessages();
    await expect(dmRow).toHaveCount(1);
  } finally {
    await Promise.all([owner.close(), peer.close()]);
  }
});
