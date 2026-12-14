import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, type Page, test as plain } from "@playwright/test";
import { pluginCommands } from "@work-system/protocol/plugins";
import { test } from "../../../tests/e2e/workspace";
import { resourceDocument } from "../src/features/plugins/sandbox";
import { showWorkspaceSidebar } from "./workspace-sidebar-fixture";

const widths = [1424, 710, 784] as const;

async function tooltip(page: Page, button: ReturnType<Page["getByRole"]>) {
  await button.hover();
  const tip = page.locator('[data-slot="tooltip-content"]:visible');
  await expect(tip).toHaveCount(1);
  await page.waitForTimeout(200);
  const text = (await tip.textContent()) ?? "";
  await page.mouse.move(0, 0);
  await expect(tip).toHaveCount(0);
  return text;
}

test("shortcut hints, ⌃⇧n registration switch and shell keys from a focused plugin File (02 S-81, S-82)", async ({
  workspaceURL,
  page,
  modelProvider,
}, info) => {
  const send = async (command: string, input: Record<string, unknown>) => {
    const response = await page.request.post(
      workspaceURL + "/api/commands/" + command,
      { data: input },
    );
    expect(response.status(), command).toBe(200);
    return response.json() as Promise<unknown>;
  };
  await send("setup.createOwner", {
    workspaceName: "Shortcut hints",
    name: "Owner",
    email: "keys@example.test",
    password: randomUUID(),
  });
  await send("workspace_model.set", {
    baseUrl: modelProvider.url,
    modelId: "integration-model",
    alias: "Fixture",
    apiKey: modelProvider.key,
  });
  const text = "Shortcut note inside the plugin";
  const bytes = Buffer.from(text);
  const attachmentId = randomUUID();
  await send("attachment.upload", {
    id: attachmentId,
    name: "keys.md",
    size: bytes.length,
    offset: 0,
    data: bytes.toString("base64"),
  });
  // An upload becomes readable once a post references it.
  const channels = (await send("channel.list", { joinedOnly: true })) as {
    id: string;
    isDefault: boolean;
  }[];
  const general = channels.find((channel) => channel.isDefault);
  if (!general) throw new Error("Missing default channel");
  await send("thread.create", {
    channelId: general.id,
    body: "[keys.md](attachment://" + attachmentId + ")",
  });
  const { viewer } = pluginCommands.resolveAttachment.output.parse(
    await send("plugin.resolveAttachment", { attachmentId }),
  );
  if (!viewer) throw new Error("Missing default Markdown plugin");

  await page.addInitScript(() => {
    const selected: unknown[] = [];
    Object.defineProperty(window, "__selected", { value: selected });
    Object.defineProperty(window, "workSystemWorkspaces", {
      value: {
        origin: "https://this-registration.example.test",
        manage: async () => {},
        select: async (target: unknown) => {
          selected.push(target);
        },
        remove: async () => {},
      },
    });
    window.addEventListener("work-system:workspace-unread-ready", (e) => {
      if (!(e instanceof CustomEvent)) return;
      const other = (n: number) => ({
        origin: "https://w" + n + ".example.test",
        workspaceId: "w" + n,
        memberId: "m" + n,
        workspaceName: "Workspace " + n,
        memberEmail: "keys@example.test",
        notifications: 0,
      });
      window.dispatchEvent(
        new CustomEvent("work-system:workspace-unread", {
          detail: {
            active: e.detail,
            // The stored order puts this registration second.
            registrations: [
              other(1),
              { ...e.detail, notifications: 0 },
              other(3),
            ],
          },
        }),
      );
    });
  });
  const selected = () =>
    page.evaluate(() =>
      (
        window as unknown as { __selected: { workspaceId: string }[] }
      ).__selected.map((r) => r.workspaceId),
    );
  await page.goto(workspaceURL);
  const receipt: Record<string, unknown> = {};

  await test.step("workspace menu rows show ⌃⇧n in stored order and the keys switch", async () => {
    await page
      .getByRole("button", { name: "Workspace menu", exact: true })
      .click();
    const rows = page.getByRole("menuitem").filter({ hasText: /⌃⇧\d/ });
    await expect(rows).toHaveCount(3);
    receipt.menu = await rows.allTextContents();
    expect(receipt.menu).toEqual([
      expect.stringMatching(/Workspace 1.*⌃⇧1/),
      expect.stringMatching(/Shortcut hints.*⌃⇧2/),
      expect.stringMatching(/Workspace 3.*⌃⇧3/),
    ]);
    await page.waitForTimeout(200);
    await page.screenshot({ path: info.outputPath("workspace-menu.png") });
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+Shift+Digit3");
    await expect.poll(selected).toEqual(["w3"]);
    // The current registration and a missing row do nothing.
    await page.keyboard.press("Control+Shift+Digit2");
    await page.keyboard.press("Control+Shift+Digit5");
    await page.keyboard.press("Control+Shift+Digit1");
    await expect.poll(selected).toEqual(["w3", "w1"]);
  });

  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await test.step("Tooltips at " + width, async () => {
      await showWorkspaceSidebar(page);
      await page.getByRole("button", { name: "DM", exact: true }).click();
      const dm = page
        .getByRole("navigation", { name: "Direct messages", exact: true })
        .locator('button[aria-label="New message"]');
      const newMessage = await tooltip(page, dm);
      expect(newMessage).toBe("New message⌘N");
      await dm.hover();
      await page.waitForTimeout(200);
      await page.screenshot({ path: info.outputPath("dm-" + width + ".png") });
      await page.mouse.move(0, 0);
      if (await page.getByRole("button", { name: "Dismiss sidebar" }).isVisible())
        await page.getByRole("button", { name: "Collapse sidebar" }).click();
      await page
        .getByRole("toolbar", { name: "Floating tabs" })
        .getByRole("button", { name: "New floating tab" })
        .click();
      const dialog = page.locator('[data-slot="floating-tab-dialog"]:visible');
      await expect(dialog).toHaveCount(1);
      const labels: Record<string, string> = {};
      for (const name of ["Minimize", "Open in split view", "Close"])
        labels[name] = await tooltip(
          page,
          dialog.getByRole("button", { name, exact: true }),
        );
      expect(labels).toEqual({
        Minimize: "MinimizeEsc",
        "Open in split view": "Open in split view",
        Close: "Close⌘W",
      });
      expect(
        await dialog
          .locator("[title]")
          .evaluateAll((els) => els.map((el) => el.getAttribute("title"))),
      ).not.toContain("Minimize");
      await dialog
        .getByRole("button", { name: "Minimize", exact: true })
        .hover();
      await page.waitForTimeout(200);
      await page.screenshot({
        path: info.outputPath("floating-" + width + ".png"),
      });
      receipt["tooltips-" + width] = { newMessage, ...labels };
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await expect(dialog).toHaveCount(0);
    });
  }

  await test.step("shell keys reach the host from a focused plugin File", async () => {
    await page.setViewportSize({ width: 1424, height: 900 });
    const target = {
      source: "installed",
      pluginId: viewer.pluginId,
      entrypoint: "file",
      attachmentId,
    };
    await page.goto(
      workspaceURL + "/#/plugin/" + encodeURIComponent(JSON.stringify(target)),
    );
    const guest = page
      .frameLocator(".ws-pane iframe")
      .frameLocator('iframe[title="Plugin content"]');
    const body = guest.getByText(text, { exact: true }).first();
    await expect(body).toBeVisible();
    const tabs = page.locator(".ws-top .ws-tab");
    const focusGuest = async () => {
      await body.click();
      await expect
        .poll(() => page.evaluate(() => document.activeElement?.tagName ?? ""))
        .toBe("IFRAME");
    };
    const before = await tabs.count();
    await focusGuest();
    await page.keyboard.press("Meta+t");
    await expect(tabs).toHaveCount(before + 1);
    // ⌘1 returns to the plugin tab, which takes focus again.
    await page.keyboard.press("Meta+Digit1");
    await focusGuest();
    const sidebar = page.locator(".ws-side");
    await expect(sidebar).not.toHaveClass(/is-collapsed/);
    await page.keyboard.press("Meta+Backslash");
    await expect(sidebar).toHaveClass(/is-collapsed/);
    await focusGuest();
    await page.keyboard.press("Meta+Backslash");
    await expect(sidebar).not.toHaveClass(/is-collapsed/);
    await focusGuest();
    await page.keyboard.press("Control+Shift+Digit3");
    await expect.poll(selected).toEqual(["w3", "w1", "w3"]);
    await focusGuest();
    await page.keyboard.press("Meta+Shift+j");
    await expect(
      page.locator('[data-slot="floating-tab-dialog"]:visible'),
    ).toHaveCount(1);
    await page.screenshot({ path: info.outputPath("plugin-to-floating.png") });
    receipt.plugin = { tabsBefore: before };
  });
  await info.attach("receipt.json", {
    body: JSON.stringify(receipt, null, 2),
    contentType: "application/json",
  });
});

plain(
  "the guest forwards unhandled shell keys once and leaves package keys alone (07 PB-16)",
  async ({ page }) => {
    const base = "http://localhost";
    const source = await readFile(
      new URL("../src/features/plugins/guest-input.js", import.meta.url),
      "utf8",
    );
    const proxy = await readFile(
      new URL("../src/features/plugins/sandbox-proxy.html", import.meta.url),
      "utf8",
    );
    const binding = randomUUID();
    const html = resourceDocument(
      '<script data-binding="' +
        binding +
        '">' +
        source +
        '</script><textarea>editing</textarea><script>document.querySelector("textarea").addEventListener("keydown",e=>{if(e.key==="Escape"&&e.altKey===false&&window.handled){e.preventDefault();}});</script>',
      {},
    );
    await page.route(base + "/**", (r) =>
      r.fulfill({
        contentType: "text/html",
        body: '<iframe title="proxy" sandbox="allow-scripts"></iframe><output></output>',
      }),
    );
    await page.goto(base);
    await page.evaluate(
      ({ html, proxy, binding }) => {
        const frame = document.querySelector("iframe");
        const out = document.querySelector("output");
        if (!frame || !out) throw Error("Missing fixture");
        window.addEventListener("message", (e) => {
          if (
            e.source === frame.contentWindow &&
            e.data?.method === "ui/notifications/sandbox-proxy-ready"
          )
            frame.contentWindow?.postMessage(
              {
                jsonrpc: "2.0",
                method: "ui/notifications/sandbox-resource-ready",
                params: { html },
              },
              "*",
            );
          if (
            e.data?.documentBinding === binding &&
            e.data.action === "host-shortcut"
          )
            out.append(
              JSON.stringify([
                e.data.code,
                e.data.meta,
                e.data.ctrl,
                e.data.shift,
              ]) + "\n",
            );
        });
        frame.srcdoc = proxy;
      },
      { html, proxy, binding },
    );
    const field = page
      .frameLocator("iframe")
      .frameLocator("iframe")
      .getByRole("textbox");
    await field.focus();
    for (const key of [
      "Meta+t",
      "Meta+c",
      "Meta+i",
      "Meta+z",
      "Escape",
      "Control+Shift+Digit2",
      "Meta+Shift+i",
      "Control+t",
      "Control+Shift+t",
      "Meta+s",
    ])
      await page.keyboard.press(key);
    await field.evaluate(() => {
      (window as unknown as { handled: boolean }).handled = true;
    });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    const lines = ((await page.locator("output").textContent()) ?? "")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    expect(lines).toEqual([
      ["KeyT", true, false, false],
      ["Escape", false, false, false],
      ["Digit2", false, true, true],
      ["KeyI", true, false, true],
      ["KeyT", false, true, false],
      ["KeyS", true, false, false],
    ]);
  },
);
