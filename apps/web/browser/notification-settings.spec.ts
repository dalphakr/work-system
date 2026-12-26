import { expect, type Locator, type Page } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

async function notifications(page: Page) {
  await page.getByRole("button", { name: "Account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Settings/ }).click();
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await dialog
    .getByRole("button", { name: "Notifications", exact: true })
    .click();
  await expect(
    dialog.getByRole("group", { name: "Show banners for" }),
  ).toBeVisible();
  return dialog;
}

async function choose(page: Page, trigger: Locator, name: string) {
  await trigger.click();
  await page.getByRole("option", { name, exact: true }).click();
}

async function openTime(
  page: Page,
  trigger: Locator,
  expected: [string, string, string],
) {
  await trigger.click();
  const list = page.getByRole("listbox").filter({
    has: page.getByRole("option", { name: expected[1], exact: true }),
  });
  await expect(list.getByRole("option", { selected: true })).toHaveText(
    expected[1],
  );
  await expect
    .poll(() =>
      list.evaluate((box) => {
        const bounds = box.getBoundingClientRect();
        const up = box.parentElement?.querySelector(
          '[data-slot="select-scroll-up-button"]',
        );
        const down = box.parentElement?.querySelector(
          '[data-slot="select-scroll-down-button"]',
        );
        const top = up?.getBoundingClientRect().bottom ?? bounds.top;
        const bottom = down?.getBoundingClientRect().top ?? bounds.bottom;
        return Array.from(box.querySelectorAll('[role="option"]'))
          .filter((option) => {
            const rect = option.getBoundingClientRect();
            return rect.top >= top - 0.5 && rect.bottom <= bottom + 0.5;
          })
          .map((option) => option.textContent);
      }),
    )
    .toEqual(expect.arrayContaining(expected));
}

test("notification settings update open channel and DM controls and retain saved levels after a retry and reload", async ({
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
    const person = await invoke(peer.request, accountCommands.getSession, {});
    const room = await invoke(owner.request, c.createChannel, {
      name: "Launch",
    });
    await invoke(peer.request, c.createChannel, { name: "Unjoined" });
    const dm = await invoke(owner.request, c.openDirect, {
      memberId: person.member.id,
    });
    const page = await owner.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(window, "Notification", {
        value: { permission: "denied" },
      });
    });
    await page.goto(`/#/channel/${room.id}`);
    await expect(
      page.getByRole("button", { name: "Notifications: Mentions" }),
    ).toBeVisible();
    const dialog = await notifications(page);
    await expect(
      dialog.getByText("Notifications are blocked for this site."),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Allow banners" }),
    ).toHaveCount(0);
    const entry = dialog.getByRole("button", {
      name: "Choose for each conversation",
    });
    const retry = dialog.getByRole("button", { name: "Try again" });
    const failure = {
      status: 500,
      json: { error: { code: "internal", message: "Save failed." } },
    };
    await page.route(
      `**/api/commands/${c.setBanner.name}`,
      (route) => route.fulfill(failure),
      { times: 1 },
    );
    const priority = dialog.getByRole("radio", {
      name: "Mentions, replies, and direct messages",
    });
    await priority.click();
    await expect(
      dialog.getByText("Couldn't save notification settings."),
    ).toBeVisible();
    await expect(
      dialog.getByRole("radio", { name: "All notifications" }),
    ).toBeChecked();
    await retry.click();
    await expect(priority).toBeChecked();
    await expect
      .poll(async () => (await invoke(owner.request, c.preferences, {})).banner)
      .toBe("mentions_replies_dms");

    const body = dialog.locator('[data-slot="settings-body"]');
    const scroll = await body.evaluate((el) => {
      el.scrollTop = 100;
      return el.scrollTop;
    });
    expect(scroll).toBeGreaterThan(0);
    await entry.click();
    const search = dialog.getByRole("searchbox", {
      name: "Search channels and direct messages",
    });
    await expect(search).toBeFocused();
    await expect(body).toHaveJSProperty("scrollTop", 0);
    await expect(
      dialog.getByRole("button", { name: "Notifications", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    await expect(
      dialog.getByRole("combobox", { name: /Unjoined|Owner/ }),
    ).toHaveCount(0);
    await search.fill("roadmap");
    await expect(
      dialog.getByText("No channels or direct messages match “roadmap”."),
    ).toBeVisible();
    await search.fill(" LAUNCH ");
    const channel = dialog.getByRole("combobox", {
      name: "Notifications for #Launch",
    });
    const direct = dialog.getByRole("combobox", {
      name: "Notifications for Invited Member",
    });
    await expect(dialog.getByRole("combobox")).toHaveCount(1);
    await page.route(
      `**/api/commands/${c.setLevel.name}`,
      (route) => route.fulfill(failure),
      { times: 1 },
    );
    await choose(page, channel, "Mute");
    await expect(
      dialog.getByText("Couldn't update notifications."),
    ).toBeVisible();
    await expect(channel.locator('[data-slot="select-value"]')).toHaveText(
      "Mentions",
    );
    await retry.click();
    await expect(channel.locator('[data-slot="select-value"]')).toHaveText(
      "Mute",
    );
    await expect(channel).toBeEnabled();
    await expect(channel).toBeFocused();
    await search.clear();
    await expect(direct.locator('[data-slot="select-value"]')).toHaveText("On");
    await dialog.getByRole("button", { name: "Back to Notifications" }).click();
    await expect(entry).toBeFocused();
    await expect(body).toHaveJSProperty("scrollTop", scroll);
    await expect(entry).toContainText("1 muted");
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "Notifications: Mute" }),
    ).toBeVisible();
    await expect(
      page
        .locator('[data-slot="sidebar-channel-item"]')
        .filter({ hasText: "Launch" })
        .locator('[aria-label="Muted"]'),
    ).toBeVisible();

    await page.getByRole("button", { name: "DM", exact: true }).click();
    const dmRow = page
      .locator('[data-slot="dm-menu-item"]')
      .filter({ hasText: "Invited Member" });
    await expect(dmRow).toBeVisible();
    await notifications(page);
    await entry.click();
    await direct.click();
    await expect(page.getByRole("option")).toHaveText(["On", "Mute"]);
    await page.getByRole("option", { name: "Mute", exact: true }).click();
    await expect(direct.locator('[data-slot="select-value"]')).toHaveText(
      "Mute",
    );
    await expect(direct).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(dmRow).toContainText("Muted");
    expect(
      (await invoke(owner.request, c.getChannel, { channelId: dm.id }))
        .notificationLevel,
    ).toBe("muted");

    await page.reload();
    await notifications(page);
    await expect(priority).toBeChecked();
    await expect(entry).toContainText("2 muted");
    await page.setViewportSize({ width: 480, height: 900 });
    await entry.click();
    await expect(search).toBeFocused();
    await expect(channel.locator('[data-slot="select-value"]')).toHaveText(
      "Mute",
    );
    await expect(direct.locator('[data-slot="select-value"]')).toHaveText(
      "Mute",
    );
    await dialog.getByRole("button", { name: "Back to Notifications" }).click();
    await expect(entry).toBeFocused();
    await expect(
      dialog.getByRole("button", { name: "Back to Settings" }),
    ).toBeVisible();
  } finally {
    await owner.close();
    await peer.close();
  }
});

test("device controls request permission only on demand, roll back failed pauses and keep a valid local schedule", async ({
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
    const page = await owner.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(window, "Notification", {
        value: {
          permission: "default",
          async requestPermission() {
            this.permission = "granted";
            return this.permission;
          },
        },
      });
    });
    await page.goto("/");
    const dialog = await notifications(page);
    const allow = dialog.getByRole("button", { name: "Allow banners" });
    await expect(allow).toBeVisible();
    await expect(dialog.getByRole("switch", { name: /Dock/ })).toHaveCount(0);
    await expect(
      dialog.getByRole("switch", { name: "Play a sound" }),
    ).toBeDisabled();
    await allow.press("Enter");
    await expect(allow).toBeHidden();
    await expect
      .poll(() => page.evaluate(() => Notification.permission))
      .toBe("granted");

    const pause = dialog.getByRole("button", { name: "Pause", exact: true });
    await expect(pause).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menu")).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: "For 30 minutes" }),
    ).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(
      page.getByRole("menuitem", { name: "For 1 hour" }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(pause).toHaveAttribute("aria-expanded", "false");
    await expect(pause).toBeFocused();
    await page.evaluate(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith("work-system:notifications:")) {
          Storage.prototype.setItem = write;
          throw new DOMException("Storage full", "QuotaExceededError");
        }
        write.call(this, key, value);
      };
    });
    await pause.click();
    await page
      .getByRole("menuitem", { name: "Until tomorrow at 8:00 AM" })
      .click();
    await expect(
      dialog.getByText("Couldn't save this setting in this browser."),
    ).toBeVisible();
    await expect(pause).toBeVisible();
    await dialog.getByRole("button", { name: "Try again" }).click();
    await expect(
      dialog.getByText("Paused until tomorrow at 8:00 AM"),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Resume" }).click();
    await expect(pause).toBeVisible();

    const quiet = dialog.getByRole("switch", { name: "Quiet hours" });
    const previews = dialog.getByRole("switch", {
      name: "Show message previews",
    });
    await quiet.click();
    const from = dialog.getByRole("combobox", { name: "From", exact: true });
    const to = dialog.getByRole("combobox", { name: "to", exact: true });
    await expect(dialog.getByText("Ends the next day")).toBeVisible();
    await openTime(page, from, ["9:30 PM", "10:00 PM", "10:30 PM"]);
    await page.getByRole("option", { name: "9:30 PM", exact: true }).click();
    await expect(from).toBeFocused();
    await openTime(page, to, ["7:30 AM", "8:00 AM", "8:30 AM"]);
    await page.getByRole("option", { name: "9:30 PM", exact: true }).click();
    await expect(
      dialog.getByText("Choose different start and end times."),
    ).toBeVisible();
    await expect(from).toHaveAttribute("aria-invalid", "true");
    await expect(to).toHaveAttribute("aria-invalid", "true");
    await previews.click();
    await expect(previews).not.toBeChecked();
    await page.reload();
    await notifications(page);
    await expect(quiet).toBeChecked();
    await expect(from.locator('[data-slot="select-value"]')).toHaveText(
      "9:30 PM",
    );
    await expect(to.locator('[data-slot="select-value"]')).toHaveText(
      "8:00 AM",
    );
    await expect(previews).not.toBeChecked();
    await quiet.click();
    await expect(from).toHaveCount(0);
    await quiet.click();
    await expect(from.locator('[data-slot="select-value"]')).toHaveText(
      "9:30 PM",
    );
  } finally {
    await owner.close();
    await peer.close();
  }
});
