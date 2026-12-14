import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

test("a closed group DM reopens from Existing conversations", async ({
  browser,
  workspaceURL,
  modelProvider,
}) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
  });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  const jay = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const peerIdentity = await invoke(peer.request, account.getSession, {});
    const invite = await invoke(owner.request, account.createInvite, {
      email: "jay@example.test",
    });
    if (!invite.link) throw new Error("Expected an invitation link.");
    const jayIdentity = await invoke(jay.request, account.acceptInvite, {
      token: new URL(invite.link).pathname.split("/").pop(),
      name: "Jay Lee",
      password: randomUUID(),
    });
    const group = await invoke(owner.request, c.createGroup, {
      channelId: randomUUID(),
      memberIds: [peerIdentity.member.id, jayIdentity.member.id],
      name: "Venue team",
    });
    await invoke(owner.request, c.closeDirect, { channelId: group.id });
    const another = await invoke(owner.request, c.createGroup, {
      channelId: randomUUID(),
      memberIds: [peerIdentity.member.id, jayIdentity.member.id],
      name: "Planning team",
    });

    const page = await owner.newPage();
    await page.goto("/");
    await page.getByRole("button", { name: "DM", exact: true }).click();
    const menu = page.getByRole("navigation", {
      name: "Direct messages",
      exact: true,
    });
    const groupRow = menu
      .locator('[data-slot="dm-menu-item"]')
      .filter({ hasText: "Venue team" });
    // The list has loaded once the self chat row is there.
    await expect(
      menu.locator('[data-slot="dm-menu-item"]').filter({
        hasText: "Owner (you)",
      }),
    ).toBeVisible();
    await expect(groupRow).toHaveCount(0);

    await menu.getByRole("button", { name: "New message" }).first().click();
    const dialog = page.getByRole("dialog", { name: "New message" });
    await dialog.getByRole("option", { name: /Invited Member/ }).click();
    await dialog.getByRole("option", { name: /Jay Lee/ }).click();
    const existing = dialog.locator('[data-slot="new-message-existing"]');
    const venue = existing.getByRole("button", { name: "Venue team" });
    const planning = existing.getByRole("button", { name: "Planning team" });
    const start = dialog.getByRole("button", { name: "Start conversation" });
    const release = Promise.withResolvers<void>();
    const openRequests: unknown[] = [];
    let createRequests = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/commands/dm.createGroup")
        createRequests++;
    });
    const recordOpen = (request: import("@playwright/test").Request) => {
      if (new URL(request.url()).pathname === "/api/commands/dm.open")
        openRequests.push(request.postDataJSON());
    };
    page.on("request", recordOpen);
    await page.route(
      "**/api/commands/dm.open",
      async (route) => {
        await release.promise;
        await route.fulfill({
          status: 500,
          json: {
            error: {
              code: "internal_error",
              message: "The server could not complete this request.",
            },
          },
        });
      },
      { times: 1 },
    );
    try {
      await venue.click();
      await expect(venue.getByRole("status")).toBeVisible();
      await expect(planning.getByRole("status")).toHaveCount(0);
      await expect(start.getByRole("status")).toHaveCount(0);
      for (const button of [venue, planning, start]) {
        await expect(button).toBeDisabled();
      }
      await dialog
        .getByRole("textbox", { name: "Name", exact: true })
        .press("Control+Enter");
    } finally {
      release.resolve();
    }
    await expect(dialog.getByRole("alert")).toHaveText(
      "Couldn't start the conversation. The server could not complete this request.",
    );
    expect(openRequests).toEqual([{ channelId: group.id }]);
    expect(createRequests).toBe(0);
    await expect(groupRow).toHaveCount(0);
    await expect(planning).toBeEnabled();
    await expect(start).toBeEnabled();
    // After the dialog succeeds, the channel screen records its own DM visit.
    const retried = page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/api/commands/dm.open",
    );
    await venue.click();
    expect((await retried).postDataJSON()).toEqual({ channelId: group.id });
    page.off("request", recordOpen);

    // dm.open by channelId puts it back in my list and opens it without
    // creating another group DM.
    await expect(dialog).toHaveCount(0);
    await expect(groupRow).toHaveCount(1);
    await expect(
      page.locator(".ws-top [data-slot=tab][data-state=active]"),
    ).toContainText("Venue team");
    const groups = (await invoke(owner.request, c.listDirect, {})).filter(
      (room) => room.type === "group_dm",
    );
    expect(groups.map((room) => room.id).sort()).toEqual(
      [group.id, another.id].sort(),
    );
    expect(createRequests).toBe(0);

    // The group result in search reopens it the same way (dm.open by ID).
    await invoke(owner.request, c.closeDirect, { channelId: group.id });
    await expect(groupRow).toHaveCount(0);
    // The composer has focus, where ⌘K adds a link, so use the sidebar button.
    await page
      .locator("aside")
      .getByRole("button", { name: "Search", exact: true })
      .click();
    await page
      .getByPlaceholder("Search threads, channels, people, and projects")
      .fill("Venue team");
    await page.getByRole("tab", { name: /^People/ }).click();
    await page
      .locator("[data-slot=search-person-result]")
      .getByRole("button", { name: "Venue team", exact: true })
      .click();
    await expect(groupRow).toHaveCount(1);
    await expect(
      page.locator(".ws-top [data-slot=tab][data-state=active]"),
    ).toContainText("Venue team");
    const afterSearch = (await invoke(owner.request, c.listDirect, {})).filter(
      (room) => room.type === "group_dm",
    );
    expect(afterSearch.map((room) => room.id).sort()).toEqual(
      [group.id, another.id].sort(),
    );
  } finally {
    await Promise.all([owner.close(), peer.close(), jay.close()]);
  }
});
