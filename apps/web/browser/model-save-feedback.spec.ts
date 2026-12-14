import { expect } from "@playwright/test";
import { aiModelCommands } from "@work-system/protocol/ai-model";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import {
  captureWidths,
  clickClock,
  expectVisibleAt,
  failRead,
  gate,
} from "./loading-feedback";

test("saving a model shows progress and keeps the draft after failure", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
    viewport: { width: 1424, height: 900 },
  });
  const member = await browser.newContext({ baseURL: workspaceURL });
  const fail = gate();
  const succeed = gate();
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const alias = "Updated integration model";
    const page = await owner.newPage();
    let attempts = 0;
    await page.route(
      `**/api/commands/${aiModelCommands.update.name}`,
      async (route) => {
        if (++attempts === 1) {
          await fail.wait;
          await route.fulfill(failRead);
        } else {
          await succeed.wait;
          await route.continue();
        }
      },
    );
    await page.goto("/#/workspace-models");
    await page
      .locator('[data-slot="ai-model-card"]')
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    const dialog = page.getByRole("dialog", {
      name: "Edit model",
      exact: true,
    });
    const input = dialog.locator('input[name="alias"]');
    const save = dialog.getByRole("button", {
      name: "Save model",
      exact: true,
    });
    const saving = dialog.getByRole("button", { name: "Saving…", exact: true });

    await input.fill(alias);
    await clickClock(save);
    const first = await expectVisibleAt(saving);
    await expect(saving).toBeDisabled();
    await expect(input).toBeDisabled();
    fail.release();
    const failed = await expectVisibleAt(
      dialog.getByText("QA request failed.", { exact: true }),
    );
    await expect(input).toHaveValue(alias);
    await clickClock(save);
    const retryFirst = await expectVisibleAt(saving);
    await captureWidths(page, info, "model-saving");
    succeed.release();
    await expect(dialog).toBeHidden();
    const complete = await page.evaluate(() => {
      const clicked = performance.getEntriesByName("qa-interaction").at(-1);
      if (!clicked) throw Error("Missing save click timestamp");
      return Math.round(performance.now() - clicked.startTime);
    });
    const { models } = await invoke(owner.request, aiModelCommands.list, {});
    expect(
      models.some((model) =>
        model.models.some((entry) => entry.alias === alias),
      ),
    ).toBe(true);
    expect(attempts).toBe(2);
    console.log(
      JSON.stringify({
        flow: "model-save",
        first,
        failed,
        retryFirst,
        complete,
      }),
    );
  } finally {
    fail.release();
    succeed.release();
    await Promise.all([owner.close(), member.close()]);
  }
});
