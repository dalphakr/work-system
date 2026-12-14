import { randomUUID } from "node:crypto";
import { expect, type Locator } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

async function scrollTopOf(scroller: Locator) {
  return scroller.evaluate((element) => Math.round(element.scrollTop));
}

async function expectScrollNear(scroller: Locator, expected: number) {
  await expect
    .poll(async () => Math.abs((await scrollTopOf(scroller)) - expected))
    .toBeLessThanOrEqual(2);
}

test("restores scroll without drift across floating minimize, Open in place, split tabs and drawers (02 S-16, S-22, S-42, S-43, S-54, S-61)", async ({
  browser,
  workspaceURL,
  modelProvider,
}) => {
  const author = await browser.newContext({ baseURL: workspaceURL });
  try {
    await author.request.post("/api/commands/setup.createOwner", {
      data: {
        workspaceName: "Scroll restoration",
        name: "Owner",
        email: "scroll-restore@example.test",
        password: randomUUID(),
      },
    });
    await author.request.post("/api/commands/workspace_model.set", {
      data: {
        baseUrl: modelProvider.url,
        modelId: "integration-model",
        alias: "Fixture",
        apiKey: modelProvider.key,
      },
    });
    const channel = await invoke(author.request, c.createChannel, {
      name: "scroll-restore-channel",
    });
    let firstThreadId = "";
    for (let i = 0; i < 24; i++) {
      const thread = await invoke(author.request, c.createThread, {
        channelId: channel.id,
        body: `Planning note ${i + 1}`,
      });
      if (!firstThreadId) firstThreadId = thread.id;
    }
    // Include a thread reference chip that expands asynchronously after mount.
    await invoke(author.request, c.createThread, {
      channelId: channel.id,
      body: `Follow up in [Planning note 1](thread://${firstThreadId})`,
    });
    for (let i = 0; i < 24; i++) {
      await invoke(author.request, c.createThread, {
        parentThreadId: firstThreadId,
        body: `Reply item ${i + 1}`,
      });
    }

    const session = await author.storageState();
    const context = await browser.newContext({
      baseURL: workspaceURL,
      storageState: session,
      viewport: { width: 1424, height: 900 },
    });
    try {
      const page = await context.newPage();
      await page.goto("/#/sent");
      const floats = page.getByRole("toolbar", { name: "Floating tabs" });
      const dialog = page.locator('[data-slot="floating-tab-dialog"]:visible');

      await test.step("Floating channel Minimize -> Reopen preserves scroll across repeated cycles and ignores composer scroll", async () => {
        await floats.getByRole("button", { name: "New floating tab" }).click();
        await page.evaluate(
          (hash) => location.assign(hash),
          `#/channel/${channel.id}`,
        );
        await expect(dialog).toContainText("Planning note 24");

        const list = dialog.locator('[data-slot="thread-list"]').first();
        await list.evaluate((element) => {
          element.scrollTop = -Math.round(element.scrollHeight / 3);
        });
        await page.waitForTimeout(350);
        // Typing a multi-line draft that scrolls inside the composer must not overwrite list scroll.
        const composer = dialog.getByRole("textbox").last();
        await composer.click();
        for (let line = 1; line <= 12; line++) {
          if (line > 1) await page.keyboard.press("Shift+Enter");
          await page.keyboard.insertText(`Draft line ${line} for scroll check`);
        }
        await page.waitForTimeout(350);
        const before = await scrollTopOf(list);
        expect(before).toBeLessThan(-200);

        // Two full Minimize -> Reopen cycles confirm zero cumulative drift after settle.
        for (let cycle = 0; cycle < 2; cycle++) {
          await dialog
            .getByRole("button", { name: "Minimize", exact: true })
            .click();
          await expect(dialog).toHaveCount(0);
          await floats
            .locator(".ws-tab")
            .last()
            .getByRole("button")
            .first()
            .click();
          await expect(dialog).toHaveCount(1);
          await expect(dialog.getByRole("textbox").last()).toContainText(
            "Draft line 1 for scroll check",
          );
          const reopenedList = dialog
            .locator('[data-slot="thread-list"]')
            .first();
          await expectScrollNear(reopenedList, before);
          // Wait past the 400ms settle window to ensure no late drift occurs.
          await page.waitForTimeout(500);
          await expectScrollNear(reopenedList, before);
        }

        // An immediate user scroll after reopen is honored and not pulled back.
        await dialog
          .getByRole("button", { name: "Minimize", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        await floats
          .locator(".ws-tab")
          .last()
          .getByRole("button")
          .first()
          .click();
        await expect(dialog).toHaveCount(1);
        const reopenedList = dialog
          .locator('[data-slot="thread-list"]')
          .first();
        await expectScrollNear(reopenedList, before);
        await reopenedList.evaluate((element) => {
          element.scrollTop = -300;
        });
        await page.waitForTimeout(500);
        await expectScrollNear(reopenedList, -300);
      });

      await test.step("Floating channel Open in place -> Back preserves scroll (02 S-61)", async () => {
        const list = dialog.locator('[data-slot="thread-list"]').first();
        await list.evaluate((element) => {
          element.scrollTop = -900;
        });
        await page.waitForTimeout(350);
        const before = await scrollTopOf(list);
        await dialog
          .locator('[data-slot="thread-row"]')
          .filter({ hasText: "Planning note 15" })
          .getByRole("link", { name: "Open thread details" })
          .click();
        await expect(dialog.locator('[data-slot="root-post"]')).toContainText(
          "Planning note 15",
        );
        await page.getByRole("button", { name: "Back", exact: true }).click();
        const backList = dialog.locator('[data-slot="thread-list"]').first();
        await expect(backList).toBeVisible();
        await page.waitForTimeout(500);
        await expectScrollNear(backList, before);
      });

      await test.step("Floating thread detail Minimize -> Reopen and Open reply in place -> Back preserve scroll", async () => {
        await page.evaluate(
          (hash) => location.assign(hash),
          `#/thread/${firstThreadId}`,
        );
        await expect(dialog).toContainText("Reply item 24");
        const body = dialog.locator('[data-slot="thread-screen-body"]').first();
        await body.evaluate((element) => {
          element.scrollTop = 450;
        });
        await page.waitForTimeout(350);
        const before = await scrollTopOf(body);
        expect(before).toBeGreaterThan(200);

        await dialog
          .getByRole("button", { name: "Minimize", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        await floats
          .locator(".ws-tab")
          .last()
          .getByRole("button")
          .first()
          .click();
        await expect(dialog).toHaveCount(1);
        const reopenedBody = dialog
          .locator('[data-slot="thread-screen-body"]')
          .first();
        await expect(reopenedBody).toBeVisible();
        await page.waitForTimeout(500);
        await expectScrollNear(reopenedBody, before);

        await dialog
          .locator('[data-slot="thread-row"]')
          .filter({ hasText: "Reply item 5" })
          .getByRole("link", { name: "Open thread details" })
          .click();
        await expect(dialog.locator('[data-slot="root-post"]')).toContainText(
          "Reply item 5",
        );
        await page.getByRole("button", { name: "Back", exact: true }).click();
        const backBody = dialog
          .locator('[data-slot="thread-screen-body"]')
          .first();
        await expect(backBody).toBeVisible();
        await page.waitForTimeout(500);
        await expectScrollNear(backBody, before);

        await dialog
          .getByRole("button", { name: "Minimize", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
      });

      await test.step("Main split tab switch away -> back preserves both channel and thread scroll", async () => {
        await page.evaluate(
          (hash) => location.assign(hash),
          `#/channel/${channel.id}`,
        );
        const main = page.locator(".ws-pane:visible").first();
        await expect(main).toContainText("Planning note 24");
        await main
          .locator('[data-slot="thread-row"]')
          .filter({ hasText: "Planning note 1" })
          .first()
          .getByRole("link", { name: "Open thread details" })
          .click({ modifiers: ["Alt"] });
        const rightPane = page.locator(".ws-pane:visible").nth(1);
        await expect(rightPane).toContainText("Reply item 24");

        const leftList = main.locator('[data-slot="thread-list"]').first();
        await leftList.evaluate((element) => {
          element.scrollTop = -800;
        });
        const rightBody = rightPane
          .locator('[data-slot="thread-screen-body"]')
          .first();
        await rightBody.evaluate((element) => {
          element.scrollTop = 450;
        });
        await page.waitForTimeout(350);
        const leftBefore = await scrollTopOf(leftList);
        const rightBefore = await scrollTopOf(rightBody);

        const tabs = page.locator(".ws-top .ws-tab");
        const addTab = page
          .locator(".ws-top")
          .getByRole("button", { name: "New tab", exact: true })
          .last();
        await addTab.click();
        await tabs.first().getByRole("button").first().click();
        await page.waitForTimeout(500);
        await expectScrollNear(
          page
            .locator(".ws-pane:visible")
            .first()
            .locator('[data-slot="thread-list"]')
            .first(),
          leftBefore,
        );
        await expectScrollNear(
          page
            .locator(".ws-pane:visible")
            .nth(1)
            .locator('[data-slot="thread-screen-body"]')
            .first(),
          rightBefore,
        );
      });

      await test.step("Drawer tab switch away -> back preserves thread scroll (02 S-54)", async () => {
        await page
          .locator(".ws-top")
          .getByRole("button", { name: "New tab", exact: true })
          .last()
          .click();
        await page.evaluate(
          (hash) => location.assign(hash),
          `#/channel/${channel.id}`,
        );
        const main = page.locator(".ws-pane:visible").first();
        await expect(main).toContainText("Planning note 24");
        const row = main
          .locator('[data-slot="thread-row"]')
          .filter({ hasText: "Planning note 1" })
          .first()
          .getByRole("link", { name: "Open thread details" });
        await row.hover();
        await page.mouse.down();
        const drawer = page.locator('[data-slot="drawer-tab"]:visible').first();
        await expect(drawer).toBeVisible();
        await page.mouse.up();
        await expect(drawer).toContainText("Reply item 24");
        const drawerBody = drawer
          .locator('[data-slot="thread-screen-body"]')
          .first();
        await drawerBody.evaluate((element) => {
          element.scrollTop = 450;
        });
        await page.waitForTimeout(350);
        const drawerBefore = await scrollTopOf(drawerBody);

        const tabs = page.locator(".ws-top .ws-tab");
        await tabs.first().getByRole("button").first().click();
        await tabs.last().getByRole("button").first().click();
        await page.waitForTimeout(500);
        await expectScrollNear(
          page
            .locator('[data-slot="drawer-tab"]:visible')
            .first()
            .locator('[data-slot="thread-screen-body"]')
            .first(),
          drawerBefore,
        );
      });
    } finally {
      await context.close();
    }
  } finally {
    await author.close();
  }
});
