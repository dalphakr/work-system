import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { settingsCommands } from "@work-system/protocol/account-settings";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { showWorkspaceSidebar } from "./workspace-sidebar-fixture";

test("DM rows show the latest post and follow new posts without a reload", async ({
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
    const ownerIdentity = await invoke(owner.request, account.getSession, {});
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
    const withJay = await invoke(owner.request, c.openDirect, {
      memberId: jayIdentity.member.id,
    });
    const withPeer = await invoke(owner.request, c.openDirect, {
      memberId: peerIdentity.member.id,
    });
    const self = (await invoke(owner.request, c.listDirect, {})).find(
      (room) => room.type === "self",
    );
    if (!self) throw new Error("Expected the self chat.");
    await invoke(owner.request, c.createThread, {
      channelId: withJay.id,
      body: "Earlier note for Jay",
    });
    await invoke(owner.request, c.createThread, {
      channelId: withPeer.id,
      body: "Draft agenda is ready",
    });

    const page = await owner.newPage();
    await page.goto("/");
    await page.getByRole("button", { name: "DM", exact: true }).click();
    const menu = page.getByRole("navigation", {
      name: "Direct messages",
      exact: true,
    });
    const rows = menu.locator('[data-slot="dm-menu-item"]');
    const row = (name: string) => rows.filter({ hasText: name });
    const order = async () =>
      (await rows.allInnerTexts()).map(
        (text) =>
          ["Owner (you)", "Jay Lee", "Invited Member"].find((name) =>
            text.includes(name),
          ) ?? text,
      );
    const tabs = page.locator(".ws-top [data-slot=tab]");
    const activeTab = page.locator(
      ".ws-top [data-slot=tab][data-state=active]",
    );
    const shots = process.env.WORK_SYSTEM_DM_SHOTS;
    const capture = async (filename: string) => {
      if (!shots) return;
      await mkdir(shots, { recursive: true });
      await page.screenshot({
        path: join(shots, filename),
        animations: "disabled",
      });
    };

    // 05 DM-23: a conversation without posts shows only its name.
    await expect(row("Owner (you)")).toHaveText(/^OWOwner \(you\)$/);
    // DM-25: the viewer's own post starts with "You: ".
    await expect(row("Invited Member")).toContainText(
      "You: Draft agenda is ready",
    );
    await expect(row("Invited Member")).toContainText("Now");
    await expect(row("Jay Lee")).toContainText("You: Earlier note for Jay");
    // DM-09: the self chat stays first, then the latest post first.
    expect(await order()).toEqual(["Owner (you)", "Invited Member", "Jay Lee"]);
    await capture("01-own-latest-post-1424.png");

    // DM-23/DM-24/DM-26: another person's post replaces the preview and
    // moves the row while the list stays open.
    const jayPost = await invoke(jay.request, c.createThread, {
      channelId: withJay.id,
      body: "Numbers look right to me",
    });
    await expect(row("Jay Lee")).toContainText("Numbers look right to me");
    await expect(row("Jay Lee")).not.toContainText("You: Numbers");
    await expect
      .poll(order)
      .toEqual(["Owner (you)", "Jay Lee", "Invited Member"]);
    await capture("02-other-latest-post-1424.png");

    // The self chat row has the same parts and stays first.
    await invoke(owner.request, c.createThread, {
      channelId: self.id,
      body: "Remember the venue",
    });
    await expect(row("Owner (you)")).toContainText("You: Remember the venue");
    await expect
      .poll(order)
      .toEqual(["Owner (you)", "Jay Lee", "Invited Member"]);

    // DM-24: a deleted post gives way to the one before it.
    await invoke(jay.request, c.deleteThread, { threadId: jayPost.id });
    await expect(row("Jay Lee")).toContainText("You: Earlier note for Jay");
    await expect
      .poll(order)
      .toEqual(["Owner (you)", "Invited Member", "Jay Lee"]);

    // DM-14: a deactivated person keeps the row with the suffix.
    await invoke(owner.request, settingsCommands.deactivate, {
      memberId: jayIdentity.member.id,
    });
    await page.reload();
    await page.getByRole("button", { name: "DM", exact: true }).click();
    await expect(row("Jay Lee (deactivated)")).toBeVisible();
    await capture("03-deactivated-1424.png");

    // 02 S-63: ⌘-click and a middle click open the conversation in a
    // background tab. The sidebar handles ⌘-click for every row, so only the
    // middle click (auxclick) proves the DM menu's own background target.
    await expect(tabs).toHaveCount(1);
    const before = (await activeTab.textContent()) ?? "";
    await row("Invited Member")
      .getByRole("button")
      .first()
      .click({
        modifiers: ["ControlOrMeta"],
      });
    await expect(tabs).toHaveCount(2);
    await expect(activeTab).toHaveText(before);
    await row("Jay Lee (deactivated)")
      .getByRole("button")
      .first()
      .click({ button: "middle" });
    await expect(tabs).toHaveCount(3);
    await expect(activeTab).toHaveText(before);
    await row("Invited Member").getByRole("button").first().click();
    await expect(activeTab).toContainText("Invited Member");

    // A middle click on a notification also opens a background tab and keeps
    // the list open.
    const channel = await invoke(owner.request, c.createChannel, {
      name: "Updates",
    });
    await invoke(peer.request, c.joinChannel, { channelId: channel.id });
    await invoke(peer.request, c.createThread, {
      channelId: channel.id,
      body: `[@Owner](member://${ownerIdentity.member.id}) please check the venue`,
    });
    await page
      .getByRole("button", { name: "Notifications, unread", exact: true })
      .click();
    const note = page
      .locator('aside [data-slot="notifications-menu-item"]')
      .filter({ hasText: "please check the venue" });
    await expect(note).toBeVisible();
    const tabCount = await tabs.count();
    await note.getByRole("button").first().click({ button: "middle" });
    await expect(tabs).toHaveCount(tabCount + 1);
    await expect(activeTab).toContainText("Invited Member");
    await expect(note).toBeVisible();

    // Back to the DM list for the narrow and dark captures.
    await page
      .getByRole("button", { name: /^Notifications/, pressed: true })
      .click();
    await expect(row("Invited Member")).toBeVisible();
    for (const width of [710, 480]) {
      await page.setViewportSize({ width, height: 900 });
      await showWorkspaceSidebar(page);
      await expect(row("Invited Member")).toBeVisible();
      await capture(`04-light-${width}.png`);
    }
    // The app theme is the dark class on the root element.
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    for (const width of [1424, 710, 480]) {
      await page.setViewportSize({ width, height: 900 });
      await showWorkspaceSidebar(page);
      await expect(row("Invited Member")).toBeVisible();
      await capture(`05-dark-${width}.png`);
    }
  } finally {
    await Promise.all([owner.close(), peer.close(), jay.close()]);
  }
});
