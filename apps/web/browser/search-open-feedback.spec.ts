import { expect, type Request } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import {
  captureWidths,
  clickClock,
  expectVisibleAt,
  failRead,
  gate,
} from "./loading-feedback";
import { openPlacementMenu } from "./open-placement-menu";

test("opening a person from Search shows progress and retries into the requested Drawer", async ({
  browser,
  modelProvider,
  workspaceURL,
}, info) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
    viewport: { width: 1424, height: 900 },
  });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  const fail = gate();
  const allow = gate();
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const identity = await invoke(peer.request, accountCommands.getSession, {});
    const page = await owner.newPage();
    const endpoint = `/api/commands/${conversationCommands.openDirect.name}`;
    const opensPerson = (request: Request) =>
      request.url().endsWith(endpoint) &&
      request.postDataJSON()?.memberId === identity.member.id;
    let attempts = 0;
    await page.route(`**${endpoint}`, async (route) => {
      if (!opensPerson(route.request())) return route.continue();
      attempts++;
      if (attempts === 1) {
        await fail.wait;
        await route.fulfill(failRead);
        return;
      }
      await allow.wait;
      await route.continue();
    });
    await page.goto("/#/search");
    const search = page.getByRole("textbox", { name: "Search query" });
    await search.fill("Invited");
    await search.press("Enter");
    await page.getByRole("tab", { name: /^People/ }).click();
    const result = page.locator('[data-slot="search-person-result"]').filter({
      hasText: "Invited Member",
    });
    const action = async () => {
      await result.click({ button: "right" });
      const submenu = await openPlacementMenu(page);
      await clickClock(
        submenu.getByRole("menuitem", { name: "Drawer", exact: true }),
      );
    };
    const progress = page.getByText("Opening conversation…", { exact: true });
    const drawer = page.locator('[data-slot="drawer-tab"]');
    await action();
    const first = await expectVisibleAt(progress);
    await expect(drawer).toHaveCount(0);
    await captureWidths(page, info, "search-person-opening");
    fail.release();
    const failed = await expectVisibleAt(
      page.getByText("QA request failed.", { exact: true }),
    );
    await action();
    const retryFirst = await expectVisibleAt(progress);
    const response = page.waitForResponse((response) =>
      opensPerson(response.request()),
    );
    allow.release();
    expect((await response).ok()).toBe(true);
    const complete = await expectVisibleAt(drawer);
    await expect(progress).toHaveCount(0);
    await expect(
      drawer.getByText("Invited Member", { exact: true }).first(),
    ).toBeVisible();
    await page.screenshot({
      path: info.outputPath("search-person-drawer-1424.png"),
    });
    expect(attempts).toBe(2);
    console.log(
      JSON.stringify({
        flow: "search-person-drawer",
        first,
        failed,
        retryFirst,
        complete,
      }),
    );
  } finally {
    fail.release();
    allow.release();
    await peer.close();
    await owner.close();
  }
});

test("a late direct conversation response respects the destination chosen after leaving Search", async ({
  browser,
  modelProvider,
  workspaceURL,
}) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
  });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  const requested = gate();
  const respond = gate();
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const identity = await invoke(peer.request, accountCommands.getSession, {});
    const page = await owner.newPage();
    const endpoint = `/api/commands/${conversationCommands.openDirect.name}`;
    const isOpen = (request: Request) =>
      request.url().endsWith(endpoint) &&
      request.postDataJSON()?.memberId === identity.member.id;
    await page.route(`**${endpoint}`, async (route) => {
      if (isOpen(route.request())) {
        requested.release();
        await respond.wait;
      }
      await route.continue();
    });
    await page.goto("/#/search");
    const search = page.getByRole("textbox", { name: "Search query" });
    await search.fill("Invited");
    await search.press("Enter");
    await page.getByRole("tab", { name: /^People/ }).click();
    const result = page.locator('[data-slot="search-person-result"]').filter({
      hasText: "Invited Member",
    });
    await result.click({ button: "right" });
    const menu = await openPlacementMenu(page);
    await clickClock(
      menu.getByRole("menuitem", { name: "Drawer", exact: true }),
    );
    const first = await expectVisibleAt(
      page.getByText("Opening conversation…"),
    );
    await requested.wait;
    const threads = page.getByRole("tab", { name: /^Threads/ });
    await threads.click();
    await expect(result).toHaveCount(0);
    const delivered = page.waitForResponse((reply) => isOpen(reply.request()));
    respond.release();
    const response = await delivered;
    expect(response.ok()).toBe(true);
    expect(await response.finished()).toBeNull();
    await page.evaluate(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    await expect(page.locator('[data-slot="drawer-tab"]')).toHaveCount(0);
    await expect(threads).toHaveAttribute("aria-selected", "true");
    console.log(
      JSON.stringify({ flow: "search-person-leave-before-response", first }),
    );
  } finally {
    respond.release();
    await peer.close();
    await owner.close();
  }
});

test("Search keeps the channel row and reports a pending leave after the menu closes", async ({
  browser,
  modelProvider,
  workspaceURL,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const peer = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
    viewport: { width: 1424, height: 900 },
  });
  const respond = gate();
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const channel = await invoke(
      owner.request,
      conversationCommands.createChannel,
      { name: "Search backlog" },
    );
    await invoke(peer.request, conversationCommands.joinChannel, {
      channelId: channel.id,
    });
    const page = await peer.newPage();
    let attempts = 0;
    await page.route(
      `**/api/commands/${conversationCommands.leaveChannel.name}`,
      async (route) => {
        expect(route.request().postDataJSON()).toEqual({
          channelId: channel.id,
        });
        attempts++;
        await respond.wait;
        await route.continue();
      },
    );
    await page.goto("/#/search");
    const search = page.getByRole("textbox", { name: "Search query" });
    await search.fill("Search backlog");
    await search.press("Enter");
    await page.getByRole("tab", { name: /^Channels/ }).click();
    const result = page.locator('[data-slot="search-channel-result"]').filter({
      hasText: "Search backlog",
    });
    await result.click({ button: "right" });
    await clickClock(page.getByRole("menuitem", { name: "Leave channel" }));
    const first = await expectVisibleAt(result.getByText("Leaving channel…"));
    await expect(
      result.getByRole("button", { name: "Search backlog" }),
    ).toBeVisible();
    await expect(
      result.getByRole("button", { name: "Join", exact: true }),
    ).toHaveCount(0);
    await captureWidths(page, info, "search-channel-leaving");
    respond.release();
    const complete = await expectVisibleAt(
      result.getByRole("button", { name: "Join", exact: true }),
    );
    expect(attempts).toBe(1);
    console.log(
      JSON.stringify({ flow: "search-channel-leave", first, complete }),
    );
  } finally {
    respond.release();
    await peer.close();
    await owner.close();
  }
});
