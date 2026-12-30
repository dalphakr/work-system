import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { test } from "../../../tests/e2e/workspace";
import { tablet } from "./host";

test.skip(!process.env.PAD_TEST_HOST, "Requires the iPad host.");

function installNotices() {
  if (window.top !== window) return;
  if (document.readyState === "loading") {
    window.addEventListener("DOMContentLoaded", installNotices, { once: true });
    return;
  }
  const bridge = Reflect.get(window, "webkit").messageHandlers.tablet;
  const previous = bridge.postMessage;
  bridge.postMessage = (message: { action: string }) =>
    message.action.startsWith("notices.")
      ? Reflect.get(window, "noticeCommand")(message)
      : previous(message);
}

test("iPad push recovery keeps the signed-in member's local preview choice", async ({
  page,
  request,
  workspaceURL,
  modelProvider,
}, info) => {
  const email = "jinsu@example.test";
  const password = randomUUID();
  const created = await request.post(
    `${workspaceURL}/api/commands/${accountCommands.createOwner.name}`,
    {
      data: { workspaceName: "Northwind", name: "Jinsu Choi", email, password },
    },
  );
  expect(created.ok()).toBe(true);
  const { member, workspace } = accountCommands.createOwner.output.parse(
    await created.json(),
  );
  const model = await request.post(
    `${workspaceURL}/api/commands/workspace_model.set`,
    {
      data: {
        baseUrl: modelProvider.url,
        modelId: "integration-model",
        alias: "Fixture",
        apiKey: modelProvider.key,
      },
    },
  );
  expect(model.ok()).toBe(true);
  page.setDefaultTimeout(10000);
  const host = await tablet(page, undefined, process.env.PAD_TEST_CLIENT);
  try {
    let permission = "granted";
    let state = "pending";
    let startedFor: string | undefined;
    let retries = 0;
    let acceptRetry = true;
    let permissionRequests = 0;
    let delayed: Promise<string> | undefined;
    const reads: (string | undefined)[] = [];
    await page.exposeFunction(
      "noticeCommand",
      (message: { action: string; accountId?: string }) => {
        switch (message.action) {
          case "notices.start":
            startedFor = message.accountId;
            return permission;
          case "notices.stop":
            startedFor = undefined;
            return true;
          case "notices.status":
            return permission;
          case "notices.permission":
            permissionRequests++;
            return permission;
          case "notices.pushStatus":
            reads.push(startedFor);
            return delayed ?? state;
          case "notices.pushRetry":
            retries++;
            return acceptRetry;
          default:
            return true;
        }
      },
    );
    // The Swift host handles sign-in and the workspace. Only notification
    // replies stand in for the device and its APNs registration.
    await page.addInitScript(installNotices);
    await page.evaluate(installNotices);
    await page.setViewportSize({ width: 1194, height: 834 });
    await page.getByLabel("Server address").fill(workspaceURL);
    await page.getByRole("button", { name: "Continue" }).tap();
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).tap();
    await expect
      .poll(() => reads.length, { timeout: 20000 })
      .toBeGreaterThan(0);
    expect(new Set(reads)).toEqual(new Set([member.id]));

    await page
      .getByRole("button", { name: "Account menu", exact: true })
      .first()
      .tap();
    await page
      .getByRole("menuitem", { name: /Settings/ })
      .first()
      .tap();
    await page
      .getByRole("dialog")
      .last()
      .getByRole("button", { name: "Notifications", exact: true })
      .first()
      .tap();
    const device = page.getByRole("region", { name: "On this device" });
    const status = device.locator("[data-push]");
    const row = device.locator('[data-setting="previews"]');
    const preview = row.getByRole("switch", { name: "Show message previews" });
    const retry = device.getByRole("button", {
      name: "Try again",
      exact: true,
    });
    const notice = "work-system:ipad-push-changed";
    const emit = (name = notice) =>
      page.evaluate((event) => window.dispatchEvent(new Event(event)), name);
    const change = async (next: string, event = notice) => {
      state = next;
      await emit(event);
    };
    const size = async (
      width: number,
      height: number,
      colorScheme: "light" | "dark",
    ) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme });
      await expect
        .poll(() =>
          page.locator("html").evaluate((el) => el.classList.contains("dark")),
        )
        .toBe(colorScheme === "dark");
    };
    const capture = async (name: string) => {
      await device.evaluate(async (el) => {
        await document.fonts.ready;
        await new Promise(requestAnimationFrame);
        const body = el.closest('[data-slot="settings-body"]');
        if (!body) throw Error("Missing settings scroller");
        body.scrollTop +=
          el.getBoundingClientRect().top -
          body.getBoundingClientRect().top -
          18;
        await new Promise(requestAnimationFrame);
      });
      expect(
        await device.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      await page.screenshot({
        path: info.outputPath(`ipad-${name}.png`),
        animations: "disabled",
      });
    };
    await expect(device).toContainText(
      "Applies to Northwind as Jinsu Choi on this iPad.",
    );
    await expect(status).toHaveText("Checking push alerts…");
    await expect(preview).toBeChecked();
    await size(480, 854, "light");
    await capture("pending-light");
    await size(1194, 834, "light");
    await change("unavailable", "focus");
    await expect(status).toHaveText(
      "Push alerts are unavailable. Background refresh may still show mentions.",
    );
    await expect(retry).toHaveCount(0);
    await capture("unavailable-light");
    await size(1424, 860, "dark");
    await capture("unavailable-dark");

    await test.step("Permission recovery takes precedence over registration errors", async () => {
      await size(480, 854, "dark");
      permission = "denied";
      await change("failed", "focus");
      await expect(
        device.getByRole("button", { name: "Open Settings" }),
      ).toHaveCount(1);
      await expect(status).toHaveCount(0);
      permission = "not-determined";
      await emit("focus");
      await expect(
        device.getByRole("button", { name: "Allow notifications" }),
      ).toHaveCount(1);
      await expect(retry).toHaveCount(0);
      permission = "granted";
      await emit("focus");
      await expect(status).toContainText("Couldn’t set up push alerts.");
      await capture("failed-dark");
      await size(710, 532, "light");
      await capture("failed-light");
      await expect(retry).toHaveAccessibleDescription(
        "Couldn’t set up push alerts.",
      );
      expect((await retry.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      await retry.focus();
      await page.keyboard.press("Enter");
      await expect(status).toHaveText("Checking push alerts…");
      await expect(
        device.getByRole("button", { name: "Pause", exact: true }),
      ).toBeFocused();
      await change("active");
      await expect(status).toHaveCount(0);
      await expect(preview).toBeChecked();
      expect(retries).toBe(1);
    });

    await test.step("Offline opt-out survives an older read, rejected retry and foreground check", async () => {
      const key = `work-system:notifications:v1:${workspaceURL}:${JSON.stringify([workspace.id, member.id])}`;
      const saved = () =>
        page.evaluate(
          (k) => JSON.parse(localStorage.getItem(k) ?? "null")?.previews,
          key,
        );
      const exposure = "Alerts may still show names and messages.";
      const old = Promise.withResolvers<string>();
      delayed = old.promise;
      const count = reads.length;
      await emit();
      await expect.poll(() => reads.length).toBeGreaterThan(count);
      delayed = undefined;
      await page.context().setOffline(true);
      await page.evaluate(() => {
        const save = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (
            this === localStorage &&
            key.startsWith("work-system:notifications:v1:")
          ) {
            Storage.prototype.setItem = save;
            throw new DOMException("Storage full", "QuotaExceededError");
          }
          save.call(this, key, value);
        };
      });
      await preview.tap();
      await expect(row.getByRole("alert")).toContainText(
        "Couldn't save this setting on this iPad.",
      );
      await expect(preview).toBeChecked();
      await expect(status).toHaveCount(0);
      await retry.tap();
      await expect(preview).not.toBeChecked();
      expect(await saved()).toBe(false);
      await change("sync");
      await expect(row.getByRole("alert")).toContainText(exposure);
      old.resolve("active");
      await expect(retry).toBeInViewport({ ratio: 1 });
      await expect(preview).toHaveAccessibleDescription(
        /Saved on this iPad.*Alerts may still show/,
      );
      await capture("sync-light");
      await size(710, 532, "dark");
      await capture("sync-dark");
      acceptRetry = false;
      await retry.tap();
      await expect.poll(() => retries).toBe(2);
      await expect(retry).toBeVisible();
      await expect(row).toContainText(exposure);
      acceptRetry = true;
      await size(480, 854, "dark");
      await retry.focus();
      await page.keyboard.press("Enter");
      await expect(preview).toBeFocused();
      await expect(row.getByRole("status")).toContainText(exposure);
      await change("saving");
      await capture("saving-dark");
      await change("pending");
      await expect(row.getByRole("status")).toContainText(exposure);
      await page.context().setOffline(false);
      await change("active", "focus");
      await expect(status).toHaveCount(0);
      await expect(preview).toHaveAccessibleDescription(
        "When off, banners hide the sender, channel, and message.",
      );
      await expect(preview).not.toBeChecked();
      expect(await saved()).toBe(false);
      expect(retries).toBe(3);
      expect(permissionRequests).toBe(0);
    });

    await test.step("Repeated setup taps never grant permission or reverse an opt-out", async () => {
      await change("failed");
      await retry.scrollIntoViewIfNeeded();
      const box = await retry.boundingBox();
      if (!box) throw Error("Missing setup action");
      const tap = () =>
        page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await tap();
      await expect(status).toHaveText("Checking push alerts…");
      await tap();
      await change("active");
      await expect(status).toHaveCount(0);
      await expect(preview).not.toBeChecked();
      expect(retries).toBe(4);
      expect(permissionRequests).toBe(0);

      await change("sync");
      await expect(row.getByRole("alert")).toContainText(
        "Alerts may still show",
      );
      await preview.tap();
      await expect(preview).toBeChecked();
      await expect(row.getByRole("alert")).toHaveCount(0);
      await change("failed");
      await expect(status).toContainText("Couldn’t set up push alerts.");
    });
  } finally {
    await host.close();
  }
});
