import { randomUUID } from "node:crypto";
import { expect, type Locator } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { test } from "../../../tests/e2e/workspace";
import type { PhonePush } from "../src/push";
import { browserHost } from "./host";
import { login } from "./login";

// Use the app's iOS navigation path in WebKit. Only the UIKit toolbar and
// platform response are substituted. Forward commands to the same test host.
function appleToolbar() {
  const receive = (text: string) =>
    Reflect.get(window, "workSystemReceive")(text);
  const forward = (message: string) => {
    const { op, bar } = JSON.parse(message);
    if (op === "restore") {
      void Reflect.get(
        window,
        "sendMessage",
      )(JSON.parse(message)).then((reply: { id: string; value: object }) => {
        receive(
          JSON.stringify({
            ...reply,
            value: { ...reply.value, platform: "ios" },
          }),
        );
      });
      return;
    }
    if (op === "bar" && bar) {
      const { token, menu } = JSON.parse(bar);
      const key = menu
        ?.flat()
        .find((item: { title: string }) => item.title === "Settings")?.key;
      if (key)
        Reflect.set(window, "openTestSettings", () =>
          receive(JSON.stringify({ event: "control", token, key })),
        );
    }
    original?.postMessage(message);
  };
  let original = Reflect.get(window, "WorkSystemMobile");
  const bridge = { postMessage: forward };
  Object.defineProperty(window, "WorkSystemMobile", {
    get: () => bridge,
    set: (value) => {
      original = value;
    },
  });
  Object.defineProperty(window, "webkit", {
    value: { messageHandlers: { workSystemMobile: bridge } },
  });
}

test("push settings preserve device privacy through repeated taps, returns and retries", async ({
  page,
  request,
  browserName,
  workspaceURL,
  modelProvider,
  playwright,
}, info) => {
  const ios = browserName === "webkit";
  const platform = ios ? "ios" : "android";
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
  const client = await playwright.request.newContext();
  if (ios) await page.addInitScript(appleToolbar);
  const width = ios ? 402 : 412;
  const height = ios ? 874 : 915;
  await page.setViewportSize({ width, height });
  page.setDefaultTimeout(9000);
  let delivery: PhonePush["state"] = "active";
  let settingsOpened = false;
  let opens = 0;
  const syncs: { prompt: boolean; previews: boolean }[] = [];
  let wait: Promise<void> | undefined;
  const host = await browserHost(page, client, workspaceURL, async (p) => {
    switch (p.op) {
      case "pushSync":
        expect(p.memberId).toBe(member.id);
        expect(p.workspaceId).toBe(workspace.id);
        syncs.push({ prompt: !!p.requestPermission, previews: !!p.previews });
        await wait;
        return { state: delivery };
      case "pushSettings":
        opens++;
        return settingsOpened;
      case "pushVisible":
      case "pushRemove":
        return true;
      case "pushDelivered":
        return [];
      case "pushOpen":
        return null;
      default:
        throw Error("Unexpected notice operation");
    }
  });
  try {
    await login(page, workspaceURL, password, email);
    const viewport = async (
      w = width,
      h = height,
      fontScale = 1,
      buttons = false,
    ) => {
      await page.setViewportSize({ width: w, height: h });
      const top = ios ? (h < 700 ? 64 : 106) : h < 700 ? 36 : 52;
      const bottom = ios ? (h < 700 ? 0 : 34) : buttons ? 48 : 24;
      await page.evaluate(
        ({ ios, top, bottom, fontScale }) => {
          if (!ios) {
            document.documentElement.style.setProperty("--top", `${top}px`);
            document.documentElement.style.setProperty(
              "--bottom",
              `${bottom}px`,
            );
          }
          Reflect.get(
            window,
            "workSystemReceive",
          )(
            JSON.stringify({
              event: "insets",
              top,
              bottom,
              fontScale,
              keyboard: 0,
            }),
          );
        },
        { ios, top, bottom, fontScale },
      );
    };
    const openSettings = async () => {
      await expect(
        page.getByRole("button", { name: /^Threads(?:,|$)/ }),
      ).toBeVisible();
      await viewport();
      if (ios) {
        await page.evaluate(() => Reflect.get(window, "openTestSettings")());
      } else {
        await page.locator(".ab-ws").tap();
        await page.getByRole("button", { name: "Settings", exact: true }).tap();
      }
    };
    await openSettings();
    const section = page.getByRole("region", { name: "Notifications" });
    await expect(section).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute(
      "data-platform",
      platform,
    );
    const capture = async (name: string) => {
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
      });
      expect(
        await section.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      await page.screenshot({
        path: info.outputPath(`${platform}-${name}.png`),
        animations: "disabled",
      });
    };
    const dark = async (night: boolean) => {
      await page.emulateMedia({ colorScheme: night ? "dark" : "light" });
      await expect
        .poll(() =>
          page.locator("html").evaluate((el) => el.classList.contains("dark")),
        )
        .toBe(night);
    };
    const showSection = () =>
      section.evaluate((el) => {
        const list = el.closest(".m-scroll");
        if (!list) throw Error("No settings scroller");
        list.scrollTop +=
          el.getBoundingClientRect().top - list.getBoundingClientRect().top;
      });
    const status = section.locator(".push-value");
    const group = section.getByRole("group");
    const toggle = section.getByRole("switch", {
      name: "Show message previews",
      exact: true,
    });
    const retry = section.getByRole("button", { name: "Try again" });
    const allow = section.getByRole("button", { name: "Allow notifications" });
    const settings = section.getByRole("button", {
      name: ios ? "Open iPhone Settings" : "Open Android settings",
    });
    const progress = section.locator(".push-progress");
    const off = async () => {
      await expect(toggle).not.toBeChecked();
      await expect(toggle).toHaveAccessibleDescription(
        "Alerts say “You have a new notification.”",
      );
    };
    const change = async (
      next: PhonePush["state"],
      event: "resume" | "pushChanged" = "pushChanged",
    ) => {
      delivery = next;
      await host.lifecycle(event);
      await expect(section.locator(".push-settings")).toHaveAttribute(
        "data-state",
        next,
      );
    };
    const rect = async (el: Locator) =>
      el.evaluate((node) => {
        const { x, y, width, height, bottom } = node.getBoundingClientRect();
        return { x, y, width, height, bottom };
      });
    const point = async (button: Locator) => {
      const box = await rect(button);
      return () =>
        page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    };
    const failLocal = () =>
      page.evaluate(() => {
        const save = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key.startsWith("work-system:phone-push:1:")) {
            Storage.prototype.setItem = save;
            throw new DOMException("Full", "QuotaExceededError");
          }
          save.call(this, key, value);
        };
      });
    const danger = "Alerts may still show names and messages.";
    const error = section.getByRole("alert");
    await expect(status).toHaveText("On");
    await expect(toggle).toBeChecked();
    await capture("active-light");
    await toggle.tap();
    await off();
    await capture("off-light");
    await change("pending");
    await expect(status).toHaveText("Checking…");
    await capture("pending");
    await change("unavailable");
    await expect(toggle).toHaveCount(0);
    await expect(section.getByRole("button")).toHaveCount(0);
    await capture("unavailable");
    await change("prompt");
    await capture("prompt");
    await dark(true);

    await test.step("Keyboard and a deliberate change during a permission request", async () => {
      let grant!: () => void;
      wait = new Promise<void>((resolve) => {
        grant = resolve;
      });
      delivery = "denied";
      await allow.focus();
      await page.keyboard.press("Enter");
      await expect(group).toBeFocused();
      await expect(progress).toHaveText("Requesting access…");
      await capture("keyboard");
      await toggle.tap();
      await expect(toggle).toBeChecked();
      await toggle.tap();
      await off();
      await toggle.focus();
      wait = undefined;
      grant();
      await expect(settings).toBeVisible();
      await expect(toggle).toBeFocused();
      await capture("denied");
      await change("prompt");
      delivery = "denied";
      await allow.focus();
      await page.keyboard.press("Space");
      await expect(settings).toBeFocused();
      await off();
    });

    await test.step("An early reply and repeated touches keep the switch at its own location", async () => {
      await change("failed");
      await capture("failed");
      const top = (await rect(toggle)).y;
      const repeat = await point(retry);
      delivery = "active";
      const count = syncs.length;
      await repeat();
      await expect(progress).toHaveText("Checking…");
      expect((await rect(toggle)).y).toBe(top);
      await capture("retry");
      const lastTouch = performance.now();
      await repeat();
      await expect(progress).toBeVisible();
      await expect(status).toBeVisible();
      expect(performance.now() - lastTouch).toBeGreaterThanOrEqual(600);
      await expect(status).toHaveText("On");
      await off();
      expect(syncs.slice(count)).toEqual([{ prompt: false, previews: false }]);
      await capture("recovered");
    });

    await test.step("Storage failure, failed remote opt-out, then preview retry across resume", async () => {
      await toggle.tap();
      await expect(toggle).toBeChecked();
      await expect(section.locator(".push-privacy-error")).toHaveCount(0);
      await failLocal();
      await toggle.tap();
      await expect(error).toHaveText("Couldn’t save this setting.");
      await expect(toggle).toBeChecked();
      await capture("local");
      delivery = "failed";
      await retry.tap();
      await expect(error).toContainText(danger);
      await expect(toggle).not.toBeChecked();
      await expect(status).toHaveText("On");
      await capture("sync");
      const repeat = await point(retry);
      delivery = "active";
      await repeat();
      await expect(section.getByText("Updating push alerts…")).toBeVisible();
      await host.lifecycle("pause");
      await repeat();
      await capture("saving");
      await host.lifecycle("resume");
      await expect(section.getByText(danger)).toBeVisible();
      await off();
      await expect(retry).toHaveCount(0);
      expect(syncs.at(-1)?.previews).toBe(false);
    });

    const expectRisk = async () => {
      await expect(toggle).not.toBeChecked();
      await expect(toggle).toHaveAccessibleDescription(
        /Saved on this .*Alerts may still show/,
      );
      await expect(section.getByText(danger)).toHaveCount(1);
      await expect(retry).toHaveCount(1);
    };
    const failAgain = async () => {
      const tap = await point(retry);
      await tap();
      await expect(retry).toHaveCount(0);
      await tap();
      await expect(section.getByText(danger)).toBeVisible();
      await expectRisk();
    };
    const unsynced = async () => {
      await toggle.tap();
      await expect(toggle).toBeChecked();
      await expect(section.locator(".push-privacy-error")).toHaveCount(0);
      delivery = "failed";
      await toggle.tap();
      await expectRisk();
    };
    await dark(!ios);
    await test.step("A failed reversal keeps the opt-out warning until an explicit retry saves On", async () => {
      await unsynced();
      await failLocal();
      await toggle.tap();
      await expectRisk();
      await expect(error).toContainText("Couldn’t turn on previews.");
      await expect(status).toHaveText("On");
      await capture("reversal");
      await failLocal();
      await failAgain();
      await expect(error).toContainText("Couldn’t turn on previews.");
      delivery = "active";
      await retry.tap();
      await expect(toggle).toBeChecked();
      await expect(section.locator(".push-privacy-error")).toHaveCount(0);
      expect(syncs.at(-1)?.previews).toBe(true);
      await toggle.tap();
      await off();
    });

    await test.step("After a reload, one setup retry registers the saved Off choice", async () => {
      await unsynced();
      await page.reload();
      await openSettings();
      await expect(group).toContainText("Couldn’t set up push alerts.");
      await expectRisk();
      await expect(retry).toHaveAccessibleDescription(
        /set up push alerts.*Alerts may still show/,
      );
      await expect(error).toHaveText(danger);
      await capture("relaunch");
      await failAgain();
      expect(syncs.at(-1)).toEqual({ previews: false, prompt: false });
      delivery = "active";
      await retry.tap();
      await expect(section.getByText(danger)).toBeVisible();
      await expect(status).toBeVisible();
      await off();
      await expect(retry).toHaveCount(0);
      expect(syncs.at(-1)).toEqual({ previews: false, prompt: false });
    });

    await test.step("Server confirmation only clears the outstanding warning", async () => {
      await unsynced();
      await failLocal();
      await toggle.tap();
      await expectRisk();
      delivery = "active";
      await host.lifecycle("pushChanged");
      await expect(section.getByText(danger)).toHaveCount(0);
      await expect(error).toContainText("Couldn’t save this setting.");
      await retry.tap();
      await expect(toggle).toBeChecked();
      await expect(section.locator(".push-privacy-error")).toHaveCount(0);
      await toggle.tap();
      await off();
    });
    await dark(true);
    await test.step("Scrolled Settings failure and return at 200% text", async () => {
      const modes = ios
        ? ([[320, 640, false]] as const)
        : ([
            [320, 640, true],
            [320, 640, false],
            [360, 660, false],
          ] as const);
      for (const [w, h, buttons] of modes) {
        const name = `${w}-${buttons ? "buttons" : "gesture"}`;
        await page.emulateMedia({ reducedMotion: "reduce" });
        await viewport(w, h, 2, buttons);
        await change("denied");
        await expect(section.locator("[data-large-text]")).toBeVisible();
        await showSection();
        settingsOpened = false;
        const nav = ios ? 0 : buttons ? 48 : 24;
        await settings.evaluate((el, nav) => {
          const list = el.closest(".m-scroll");
          if (!list) throw Error("Missing list");
          list.scrollTop +=
            el.getBoundingClientRect().bottom - innerHeight + nav + 12;
        }, nav);
        await settings.tap();
        await expect(error).toHaveText("Couldn’t open Settings.");
        await expect(settings).toHaveAccessibleDescription(/Go to Settings/);
        await capture(`${name}-manual`);
        if (!ios) {
          await page.mouse.move(w - 20, 200);
          const position = () =>
            section.evaluate((el) => el.closest(".m-scroll")?.scrollTop ?? 0);
          const start = await position();
          await page.mouse.wheel(0, 210);
          await expect.poll(position).toBe(start + 210);
        }
        const before = await rect(settings);
        const top = (await rect(toggle)).y;
        const open = await point(settings);
        const prior = opens;
        settingsOpened = true;
        await open();
        await expect(progress).toHaveText("Opening settings…");
        await capture(`${name}-progress`);
        const held = await rect(progress);
        expect(held.y).toBeGreaterThanOrEqual(before.y - 1);
        expect(held.bottom).toBeLessThanOrEqual(before.bottom + 1);
        expect(held.bottom).toBeLessThan(h - nav);
        expect((await rect(toggle)).y).toBe(top);
        if (!ios)
          await expect(group.locator(".push-delivery")).toHaveCSS(
            "transition-property",
            "none",
          );
        await open();
        await host.lifecycle("pause");
        delivery = "active";
        await host.lifecycle("resume");
        await expect(progress).toBeVisible();
        await expect(status).toBeVisible();
        await expect(status).toHaveText("On");
        await off();
        expect(opens).toBe(prior + 1);
        const result = await rect(status);
        const toolbar = await section.evaluate(
          (el) => el.closest(".m-scroll")?.getBoundingClientRect().top ?? 0,
        );
        console.log(platform, name, { before, held, result, toolbar });
        expect(result.y).toBeGreaterThanOrEqual(toolbar);
        expect(result.bottom).toBeLessThan(h - nav);
        await capture(`${name}-result`);
      }
    });
    expect(host.errors).toEqual([]);
  } finally {
    host.close();
    await client.dispose();
  }
});
