import { expect } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { managementCommands } from "@work-system/protocol/projects";
import { test } from "../../../tests/e2e/project-flow/fixture";
import { invoke } from "../../../tests/e2e/setup-accounts";
import { gate } from "./loading-feedback";
import { setupProjectPair } from "./project-pair";

for (const [change, warmed] of [
  ["revoke access", false],
  ["move read position", false],
  ["revoke access", true],
  ["move read position", true],
] as const) {
  test(`the first channel page waits for the current visit when other sessions ${change} (cached detail: ${warmed})`, async ({
    browser,
    workspaceURL,
    modelProvider,
    projectFlow: { github },
  }) => {
    const owner = await browser.newContext({ baseURL: workspaceURL });
    const peer = await browser.newContext({ baseURL: workspaceURL });
    const channelRead = gate();
    try {
      const { project, peerSession } = await setupProjectPair(
        owner.request,
        peer.request,
        workspaceURL,
        modelProvider,
        github,
      );
      const room = await invoke(owner.request, c.createChannel, {
        projectId: project.id,
        name: "Opening race",
      });
      const channelId = room.id;
      await invoke(peer.request, c.joinChannel, { channelId });
      const first = await invoke(owner.request, c.createThread, {
        channelId,
        body: "First private project post",
      });
      const last = await invoke(owner.request, c.createThread, {
        channelId,
        body: "Latest private project post",
      });
      const page = await peer.newPage();
      // An HTTP-only visit must also handle a stale sidebar snapshot.
      await page.routeWebSocket("**/*", () => {});
      // Opening a post first caches channel.get without loading the channel feed.
      await page.goto(warmed ? `/#/thread/${first.id}` : "/");
      if (warmed) {
        await expect(page.locator('[data-slot="root-post"]')).toContainText(
          first.body,
        );
      }
      const link = page
        .getByRole("navigation", { name: "Home", exact: true })
        .locator('[data-slot="sidebar-channel-item"]')
        .filter({ hasText: room.name });
      await expect(link).toBeVisible();
      await page.route("**/api/commands/channel.get", async (route) => {
        if (route.request().postDataJSON().channelId === channelId) {
          await channelRead.wait;
        }
        await route.continue();
      });
      const firstPage = page.waitForResponse(
        (r) =>
          r.url().endsWith("/thread.listInChannel") &&
          r.request().postDataJSON().channelId === channelId,
        { timeout: 5000 },
      );
      await link.click();
      expect((await (await firstPage).json()).threads).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: last.id })]),
      );
      await expect(page.getByText(last.body, { exact: true })).toHaveCount(0);
      if (change === "revoke access") {
        await invoke(owner.request, managementCommands.changeMember, {
          projectId: project.id,
          userId: peerSession.member.id,
          role: null,
        });
        const denied = page.waitForResponse(
          (r) =>
            r.url().endsWith("/channel.get") &&
            r.request().postDataJSON().channelId === channelId,
        );
        channelRead.release();
        expect([403, 404]).toContain((await denied).status());
        await expect(page.getByText(last.body, { exact: true })).toHaveCount(0);
      } else {
        await invoke(peer.request, c.markRead, {
          channelId,
          threadId: first.id,
        });
        const actual = await invoke(peer.request, c.getChannel, {
          channelId,
        });
        expect(actual.unread).toBe(true);
        const corrected = page.waitForRequest(
          (r) =>
            r.url().endsWith("/thread.listInChannel") &&
            r.postDataJSON().channelId === channelId &&
            r.postDataJSON().around?.at === actual.lastReadAt,
        );
        channelRead.release();
        await corrected;
        await expect(page.getByText(last.body, { exact: true })).toBeVisible();
      }
    } finally {
      channelRead.release();
      await peer.close();
      await owner.close();
    }
  });
}
