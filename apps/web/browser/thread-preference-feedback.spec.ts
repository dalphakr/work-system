import { expect } from "@playwright/test";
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

test("Later and Follow show their expected state before the reply and restore it on failure", async ({
  browser,
  modelProvider,
  workspaceURL,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const peer = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
    colorScheme: "light",
  });
  const fail = gate();
  const allow = gate();
  const failFollow = gate();
  const allowFollow = gate();
  let saves = 0;
  let removals = 0;
  let follows = 0;
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const channel = await invoke(owner.request, c.createChannel, {
      name: "Updates",
      description: "",
    });
    await invoke(peer.request, c.joinChannel, { channelId: channel.id });
    const thread = await invoke(owner.request, c.createThread, {
      channelId: channel.id,
      body: "Save this update to Later.",
    });
    const page = await peer.newPage();
    await page.route(`**/api/commands/${c.save.name}`, async (route) => {
      if (++saves === 1) {
        await fail.wait;
        await route.fulfill(failRead);
        return;
      }
      await allow.wait;
      await route.continue();
    });
    await page.route(`**/api/commands/${c.unsave.name}`, (route) => {
      removals++;
      return route.continue();
    });
    await page.goto(`/#/channel/${channel.id}`);
    const row = page.locator(`[data-thread-row-focus="${thread.id}"]`);
    const saved = row.getByRole("img", { name: "Saved for later" });
    await expect(saved).toHaveCount(0);
    await row.click({ button: "right" });
    await clickClock(page.getByRole("menuitem", { name: "Save for later" }));
    const first = await expectVisibleAt(saved);
    await row.focus();
    await page.keyboard.press("a");
    const authoritative = async () =>
      (await invoke(peer.request, c.getThread, { threadId: thread.id })).thread
        .savedState;
    expect(await authoritative()).toBeNull();
    fail.release();
    const failed = await expectVisibleAt(
      page.getByText("Couldn't update Later.", { exact: true }),
    );
    await expect(saved).toHaveCount(0);
    await row.evaluate((element) =>
      element.addEventListener(
        "keydown",
        () => performance.mark("qa-interaction"),
        { capture: true, once: true },
      ),
    );
    await row.press("a");
    const retryFirst = await expectVisibleAt(saved);
    await captureWidths(page, info, "thread-preference-saving");
    const response = page.waitForResponse((result) =>
      result.url().endsWith(`/api/commands/${c.save.name}`),
    );
    allow.release();
    expect((await response).ok()).toBe(true);
    const complete = await expectVisibleAt(saved);
    expect(await authoritative()).toBe("saved");
    expect(saves).toBe(2);
    expect(removals).toBe(0);
    console.log(
      JSON.stringify({
        flow: "thread-preference-saving",
        first,
        failed,
        retryFirst,
        complete,
      }),
    );

    const following = async () =>
      (await invoke(peer.request, c.getThread, { threadId: thread.id })).thread
        .isFollowing;
    expect(await following()).toBe(false);
    await page.route(`**/api/commands/${c.follow.name}`, async (route) => {
      expect(route.request().postDataJSON()).toEqual({ threadId: thread.id });
      if (++follows === 1) {
        await failFollow.wait;
        await route.fulfill(failRead);
        return;
      }
      await allowFollow.wait;
      await route.continue();
    });
    const menu = (name: "Follow thread" | "Unfollow thread") =>
      page.getByRole("menuitem", { name: new RegExp(`^${name}(?: F)?$`) });
    const openMenu = () => row.click({ button: "right" });
    await openMenu();
    await clickClock(menu("Follow thread"));
    await openMenu();
    const followFirst = await expectVisibleAt(menu("Unfollow thread"));
    expect(await following()).toBe(false);
    await page.keyboard.press("Escape");
    failFollow.release();
    const followFailed = await expectVisibleAt(
      page.getByText("Couldn't update thread following.", { exact: true }),
    );
    await openMenu();
    await clickClock(menu("Follow thread"));
    await openMenu();
    const followRetryFirst = await expectVisibleAt(menu("Unfollow thread"));
    await page.keyboard.press("Escape");
    const followed = page.waitForResponse((result) =>
      result.url().endsWith(`/api/commands/${c.follow.name}`),
    );
    allowFollow.release();
    expect((await followed).ok()).toBe(true);
    await expect.poll(following).toBe(true);
    expect(follows).toBe(2);
    console.log(
      JSON.stringify({
        flow: "thread-preference-following",
        menuReopened: true,
        first: followFirst,
        failed: followFailed,
        retryFirst: followRetryFirst,
      }),
    );
  } finally {
    fail.release();
    allow.release();
    failFollow.release();
    allowFollow.release();
    await owner.close();
    await peer.close();
  }
});
