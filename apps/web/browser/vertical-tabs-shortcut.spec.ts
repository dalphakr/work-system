import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect } from "@playwright/test";
import { conversationCommands } from "@work-system/protocol/conversations";
import { test } from "../../../tests/e2e/workspace";

test("⌃T opens the vertical tab list and the Tabs button shows the key (02 S-76, S-81, S-82)", async ({
  page,
  workspaceURL,
  modelProvider,
}, info) => {
  page.setDefaultTimeout(8000);
  const send = async (name: string, data: Record<string, unknown>) => {
    const result = await page.request.post(
      `${workspaceURL}/api/commands/${name}`,
      { data },
    );
    expect(result.ok(), `${name} HTTP ${result.status()}`).toBe(true);
    return result.json();
  };
  await send("setup.createOwner", {
    workspaceName: "Work System",
    name: "Workspace Owner",
    email: "owner@example.test",
    password: randomUUID(),
  });
  await send("workspace_model.set", {
    baseUrl: modelProvider.url,
    modelId: "integration-model",
    alias: "Integration model",
    apiKey: modelProvider.key,
  });
  const channel = conversationCommands.createChannel.output.parse(
    await send("channel.create", { name: "shortcut-fixture" }),
  );
  await send("thread.create", { channelId: channel.id, body: "First note" });
  const receipt: Record<string, unknown> = {};
  await page.setViewportSize({ width: 1424, height: 900 });
  await page.goto(workspaceURL);
  await page
    .getByRole("navigation", { name: "Home", exact: true })
    .getByRole("button", { name: channel.name, exact: true })
    .click();
  const tabs = page.locator(".ws-top .ws-tab");
  const channelTab = tabs.getByRole("button", {
    name: new RegExp(`^Work System \\| ${channel.name}`),
  });
  await expect(channelTab).toBeVisible();

  // ⌘⇧T still reopens the closed tab.
  await page.keyboard.press("Meta+T");
  await expect(tabs).toHaveCount(2);
  await channelTab.click();
  await page.keyboard.press("Meta+W");
  await expect(tabs).toHaveCount(1);
  await page.keyboard.press("Meta+Shift+T");
  await expect(tabs).toHaveCount(2);
  await expect(channelTab).toHaveAttribute("aria-current", "page");
  receipt.reopenClosedTab = "⌘⇧T reopened the channel tab";

  // ⌃⇧T no longer switches the tab list.
  const vertical = page.locator('[data-tab-list="vertical"]');
  await page.keyboard.press("Control+Shift+T");
  await page.waitForTimeout(400);
  await expect(vertical).toHaveCount(0);
  receipt.ctrlShiftT = "no vertical list";

  // ⌃T from a focused composer with the sidebar collapsed.
  await page.keyboard.press("Meta+Backslash");
  await expect(page.locator(".ws-side.is-collapsed")).toHaveCount(1);
  const composer = page.locator(".ws-pane [contenteditable=true]").first();
  await composer.click();
  await page.keyboard.type("ab");
  await expect(composer).toBeFocused();
  await page.keyboard.press("Control+T");
  await expect(vertical).toBeVisible();
  await expect(page.locator(".ws-side.is-collapsed")).toHaveCount(0);
  const current = vertical.locator("[data-focused] button[aria-current=page]");
  await expect(current).toBeFocused();
  await expect(composer).toContainText("ab");
  receipt.ctrlT = {
    focused: await current.getAttribute("aria-label"),
    composerText: await composer.innerText(),
  };
  await page.screenshot({ path: info.outputPath("ctrl-t-1424.png") });

  const shapes: Record<string, unknown> = {};
  for (const width of [1424, 710, 784]) {
    await page.setViewportSize({ width, height: 900 });
    if (width === 710) {
      await expect(
        page.getByRole("button", { name: "Expand sidebar" }),
      ).toBeVisible();
      await page.keyboard.press("Control+T");
      await expect(current).toBeFocused();
    }
    const button = page.getByRole("button", { name: "Tabs", exact: true });
    await expect(button).toBeVisible();
    await button.hover();
    const tip = page.locator('[data-slot="tooltip-content"]:visible');
    await expect(tip).toContainText("Tabs");
    await expect(tip.locator("kbd")).toHaveText("⌃T");
    await page.screenshot({ path: info.outputPath(`tooltip-${width}.png`) });
    await page.mouse.move(width / 2, 880);
    await expect(tip).toHaveCount(0);
    await button.click({ button: "right" });
    const item = page.getByRole("menuitem", { name: /Open Tabs/ });
    await expect(item).toBeVisible();
    await expect(
      item.locator('[data-slot="context-menu-shortcut"]'),
    ).toHaveText("⌃T");
    await page.screenshot({ path: info.outputPath(`menu-${width}.png`) });
    await page.keyboard.press("Escape");
    await expect(item).toHaveCount(0);
    shapes[width] = {
      layout: await page
        .locator('[data-slot="app-list-area"]')
        .evaluate((e) =>
          e.classList.contains("flex-col") && e.classList.contains("pb-1")
            ? "landscape"
            : "portrait",
        ),
      paneWidth: await page
        .locator(".ws-pane")
        .first()
        .evaluate((e) => Math.round(e.getBoundingClientRect().width)),
    };
  }
  receipt.widths = shapes;
  await writeFile(
    info.outputPath("receipt.json"),
    JSON.stringify(receipt, null, 2),
  );
});
