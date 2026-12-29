import { expect } from "@playwright/test";
import { test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";

test.skip(!process.env.PAD_TEST_HOST, "Requires the iPad host.");

test("notification permission, app badge and returning from Settings stay bound to the iPad", async ({
  page,
  scenario,
}, info) => {
  const host = await tablet(page);
  try {
    await page.setViewportSize({ width: 1194, height: 834 });
    await connect(page, scenario);
    // Only the OS permission prompt and device badge are substituted. The
    // signed-in account, unread counts and preference store are real.
    let permission = "not-determined";
    let settingsOpened = false;
    let failRead = true;
    let failPrompt = true;
    const badgeCounts: number[] = [];
    let settingsRequests = 0;
    await page.exposeFunction(
      "tabletPermission",
      (input: { action: string; count?: number }) => {
        switch (input.action) {
          case "notices.status":
            if (failRead) throw Error("Permission could not be read");
            return permission;
          case "notices.permission":
            if (failPrompt) throw Error("Permission sheet unavailable");
            permission = "denied";
            return permission;
          case "notices.settings":
            settingsRequests++;
            return settingsOpened;
          case "notices.badge":
            badgeCounts.push(input.count ?? -1);
            return true;
          default:
            throw Error("Unexpected notification command");
        }
      },
    );
    await page.evaluate(() => {
      const bridge = Reflect.get(window, "webkit").messageHandlers.tablet;
      const previous = bridge.postMessage;
      bridge.postMessage = (message: { action: string }) =>
        [
          "notices.status",
          "notices.permission",
          "notices.settings",
          "notices.badge",
        ].includes(message.action)
          ? Reflect.get(window, "tabletPermission")(message)
          : previous(message);
    });
    await page
      .getByRole("button", { name: "Account menu", exact: true })
      .first()
      .tap();
    await page
      .getByRole("menuitem", { name: /Settings/ })
      .first()
      .tap();
    const dialog = page.getByRole("dialog").last();
    await dialog
      .getByRole("button", { name: "Notifications", exact: true })
      .first()
      .tap();
    const panel = dialog.locator('[data-slot="notification-settings"]');
    const device = panel.getByRole("region", { name: "On this device" });
    const capture = (name: string) =>
      page.screenshot({
        path: info.outputPath(`${name}.png`),
        animations: "disabled",
      });
    const warning = device.getByRole("alert");
    const focus = () =>
      page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const expectTablet = async () => {
      await expect(device).toContainText("on this iPad");
      await expect(device).not.toContainText(
        /this Mac|[Bb]rowser|System Settings|Dock/,
      );
    };
    await expect(warning).toContainText(
      "Couldn't check notification access on this iPad.",
    );
    await expectTablet();
    await capture("notices-read-failure");
    failRead = false;
    await focus();
    const allow = device.getByRole("button", {
      name: "Allow notifications",
      exact: true,
    });
    await expect(allow).toBeVisible();
    await device.getByRole("heading").scrollIntoViewIfNeeded();
    await capture("notices-initial");
    await expectTablet();
    await allow.tap();
    await expect(warning).toContainText(
      "Couldn't request notification access on this iPad.",
    );
    await capture("notices-permission-failure");
    failPrompt = false;
    await allow.tap();
    const settings = device.getByRole("button", {
      name: "Open Settings",
      exact: true,
    });
    await expect(settings).toBeVisible();
    await page.setViewportSize({ width: 480, height: 854 });
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await settings.scrollIntoViewIfNeeded();
    await capture("notices-denied");
    await settings.tap();
    await expect.poll(() => settingsRequests).toBe(1);
    await expectTablet();
    await expect(warning).toContainText("Couldn't open Settings.");
    await expect(warning).toContainText(
      "Settings › Notifications › Work System",
    );
    await focus();
    await expect(warning).toBeInViewport({ ratio: 0.95 });
    await capture("notices-settings-unavailable");
    await page.setViewportSize({ width: 480, height: 540 });
    await settings.scrollIntoViewIfNeeded();
    await settings.tap();
    await expect.poll(() => settingsRequests).toBe(2);
    await expect(warning).toBeInViewport({ ratio: 0.95 });
    await capture("notices-settings-short");
    await page.setViewportSize({ width: 480, height: 854 });
    settingsOpened = true;
    await settings.tap();
    await expect.poll(() => settingsRequests).toBe(3);
    await expect(warning).toBeHidden();
    await expect(settings).toBeVisible();
    permission = "granted";
    await focus();
    await expect(settings).toBeHidden();
    await expectTablet();
    const badge = device.getByRole("switch", {
      name: "Show unread count on the app icon",
      exact: true,
    });
    await badge.scrollIntoViewIfNeeded();
    await capture("notices-allowed");
    await expect(badge).toBeChecked();
    await page.evaluate(() => {
      const save = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (
          this === localStorage &&
          key.startsWith("work-system:notifications:v1:")
        ) {
          Storage.prototype.setItem = save;
          throw new DOMException(
            "No space left on the device.",
            "QuotaExceededError",
          );
        }
        save.call(this, key, value);
      };
    });
    await badge.tap();
    const retry = device.getByRole("button", {
      name: "Try again",
      exact: true,
    });
    await expect(device).toContainText(
      "Couldn't save this setting on this iPad.",
    );
    await expect(badge).toBeChecked();
    await retry.scrollIntoViewIfNeeded();
    await capture("notices-badge-save-failed");
    await retry.tap();
    await expect(retry).toBeHidden();
    await expect(badge).not.toBeChecked();
    await expect.poll(() => badgeCounts.at(-1)).toBe(0);
    await badge.scrollIntoViewIfNeeded();
    await capture("notices-badge-off");
    await badge.tap();
    await expect(badge).toBeChecked();
    await expect.poll(() => badgeCounts.at(-1)).toBeGreaterThan(0);
    console.log("Badge count history", badgeCounts);
  } finally {
    await host.close();
  }
});
