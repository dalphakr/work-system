import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { conversationCommands } from "@work-system/protocol/conversations";
import { test } from "../../../tests/e2e/workspace";

test("an app context menu offers Copy for the selected text under the pointer (02 S-95)", async ({
  page,
  workspaceURL,
  modelProvider,
}) => {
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
    workspaceName: "Copy Menu QA",
    name: "Owner",
    email: "owner@example.test",
    password: randomUUID(),
  });
  await send("workspace_model.set", {
    baseUrl: modelProvider.url,
    modelId: "fixture",
    alias: "Fixture",
    apiKey: modelProvider.key,
  });
  const channel = conversationCommands.createChannel.output.parse(
    await send("channel.create", { name: "copy-check" }),
  );
  const body = "Selected words stay copyable from the row menu";
  await send("thread.create", { channelId: channel.id, body });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: workspaceURL,
  });
  await page.goto(`${workspaceURL}/#/channel/${channel.id}`);

  const row = page
    .locator('[data-slot="thread-row"]')
    .filter({ hasText: body });
  await expect(row).toBeVisible();
  const menu = page.getByRole("menu");

  // Without a selection the row menu starts with its own items.
  await row.locator("[data-thread-link]").click({ button: "right" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /^Copy⌘C$/ })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "Copy text" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  // Select "stay copyable" and right-click on it.
  const point = await row.getByText(body).evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const node = walker.nextNode();
    if (!node?.textContent) throw new Error("no text node");
    const start = node.textContent.indexOf("stay copyable");
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + "stay copyable".length);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const rect = range.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(point.x, point.y, { button: "right" });
  await expect(menu).toBeVisible();
  const first = menu.getByRole("menuitem").first();
  await expect(first).toHaveText("Copy⌘C");
  await expect(menu.getByRole("menuitem", { name: "Copy text" })).toBeVisible();
  await page.waitForTimeout(200);
  await page.screenshot({ path: test.info().outputPath("copy-menu.png") });
  await first.click();
  await expect(menu).toHaveCount(0);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "stay copyable",
  );

  // When the clipboard API refuses, Copy still copies the selection like ⌘C.
  await page.evaluate(async () => {
    await navigator.clipboard.writeText("");
    navigator.clipboard.writeText = () =>
      Promise.reject(new DOMException("Denied", "NotAllowedError"));
  });
  await page.mouse.click(point.x, point.y, { button: "right" });
  await expect(first).toHaveText("Copy⌘C");
  await first.click();
  await expect(menu).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("stay copyable");

  // A selection elsewhere does not add Copy to the menu opened away from it.
  await row.evaluate(() => {
    const selection = window.getSelection();
    const heading = document.querySelector("h1, h2");
    if (!selection || !heading) return;
    selection.selectAllChildren(heading);
  });
  const box = await row.boundingBox();
  if (!box) throw new Error("row has no box");
  await page.mouse.click(box.x + box.width - 8, box.y + box.height - 4, {
    button: "right",
  });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem").first()).not.toHaveText("Copy⌘C");
  await page.screenshot({ path: test.info().outputPath("row-menu.png") });
});
