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

test("saving an edited message keeps the draft through a failure and later typing", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
    viewport: { width: 1424, height: 900 },
  });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  const first = gate();
  const second = gate();
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const channel = await invoke(owner.request, c.createChannel, {
      name: "Edit updates",
    });
    await invoke(peer.request, c.joinChannel, { channelId: channel.id });
    const original = await invoke(owner.request, c.createThread, {
      channelId: channel.id,
      body: "Original message",
    });
    const page = await owner.newPage();
    const submitted: string[] = [];
    await page.route(`**/api/commands/${c.editThread.name}`, async (route) => {
      const input = route.request().postDataJSON();
      if (input.threadId !== original.id) return route.fallback();
      submitted.push(input.body);
      if (submitted.length === 1) {
        await first.wait;
        return route.fulfill(failRead);
      }
      if (submitted.length === 2) await second.wait;
      await route.continue();
    });
    await page.goto(`/#/channel/${channel.id}`);
    const row = page.locator(`[data-thread-row-focus="${original.id}"]`);
    await row.getByText("Original message").click({ button: "right" });
    await page.getByRole("menuitem", { name: /^Edit\b/ }).click();
    const edit = row.getByRole("textbox", { name: "Edit message" });
    const save = row.getByRole("button", { name: /^(?:Loading )?Save$/ });
    await edit.fill("First change");
    await clickClock(save);
    const pending = await expectVisibleAt(
      save.locator('[data-slot="spinner"]'),
    );
    await edit.press("Escape");
    await expect(edit).toHaveText("First change");
    await expect(save).toBeDisabled();
    await captureWidths(page, info, "edit-saving");
    first.release();
    await expect(row.getByRole("alert")).toContainText(
      "Couldn't save changes.",
    );
    await expect(edit).toHaveText("First change");
    const read = async () =>
      (await invoke(peer.request, c.getThread, { threadId: original.id }))
        .thread.body;
    expect(await read()).toBe("Original message");
    await clickClock(save);
    const retry = await expectVisibleAt(save.locator('[data-slot="spinner"]'));
    await edit.fill("Second change");
    second.release();
    await expect(save).toBeEnabled();
    await expect(edit).toHaveText("Second change");
    expect(await read()).toBe("First change");
    await clickClock(save);
    await expect(edit).toHaveCount(0);
    const complete = await expectVisibleAt(
      row.getByText("Second change", { exact: true }),
    );
    expect(await read()).toBe("Second change");
    expect(submitted).toEqual([
      "First change",
      "First change",
      "Second change",
    ]);
    console.log(
      JSON.stringify({ pending, retry, complete, requests: submitted.length }),
    );
  } finally {
    first.release();
    second.release();
    await owner.close();
    await peer.close();
  }
});
