import { expect, type Locator } from "@playwright/test";
import { issueCommands } from "@work-system/protocol/projects";
import { invoke } from "../../../tests/e2e/setup-accounts";
import { test } from "./home-project-fixture";
import {
  captureWidths,
  clickClock,
  expectVisibleAt,
  failRead,
  gate,
} from "./loading-feedback";

async function enterWithClock(input: Locator) {
  await input.evaluate((element) => {
    element.addEventListener(
      "keydown",
      () => performance.mark("qa-interaction"),
      {
        capture: true,
        once: true,
      },
    );
  });
  await input.press("Enter");
}

test("Issue title edit shows progress before the response and retains the input on failure", async ({
  browser,
  page,
  project,
  workspaceURL,
}, info) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    storageState: await page.context().storageState(),
  });
  const failure = gate();
  const success = gate();
  const regeneration = gate();
  let requests = 0;
  let regenerations = 0;
  try {
    const issue = await invoke(owner.request, issueCommands.create, {
      channelId: project.channelId,
      body: "Inspect the issue title feedback.",
      title: "Original title",
    });
    await page.setViewportSize({ width: 1424, height: 900 });
    await page.goto(workspaceURL);
    const home = page.getByRole("navigation", { name: "Home", exact: true });
    const group = home.locator('[data-slot="sidebar-items"]').filter({
      has: page.getByText("Project flow", { exact: true }),
    });
    await group.getByRole("button", { name: "Issues", exact: true }).click();
    const input = page.getByRole("textbox", {
      name: "Issue title",
      exact: true,
    });
    const rename = async () => {
      await page
        .getByText("Original title", { exact: true })
        .click({ button: "right" });
      await page
        .getByRole("menuitem", { name: "Rename issue", exact: true })
        .click();
      await expect(input).toBeVisible();
    };
    await page.route(
      `**/api/commands/${issueCommands.update.name}`,
      async (route) => {
        expect(route.request().postDataJSON()).toEqual({
          threadId: issue.threadId,
          title: "Edited issue title",
        });
        if (++requests === 1) {
          await failure.wait;
          await route.fulfill(failRead);
        } else {
          await success.wait;
          await route.continue();
        }
      },
    );
    await rename();
    await input.fill("Discarded title");
    await input.press("Escape");
    await expect(input).toBeHidden();
    expect(requests).toBe(0);
    await rename();
    await input.fill("Edited issue title");
    await enterWithClock(input);
    const pending = page
      .getByRole("status")
      .filter({ hasText: "Saving issue title…" });
    const first = await expectVisibleAt(pending);
    await expect(input).toHaveAttribute("aria-busy", "true");
    await input.press("Enter");
    expect(requests).toBe(1);
    failure.release();
    const failed = await expectVisibleAt(
      page.getByRole("alert").filter({
        hasText: "QA request failed.",
      }),
    );
    await expect(input).toHaveValue("Edited issue title");
    await enterWithClock(input);
    const retryFirst = await expectVisibleAt(pending);
    await captureWidths(page, info, "issue-saving-title");
    success.release();
    const updated = page.getByText("Edited issue title", { exact: true });
    const complete = await expectVisibleAt(updated);
    await expect(input).toBeHidden();
    expect(requests).toBe(2);
    console.log(
      JSON.stringify({
        flow: "issue-title-save",
        first,
        failed,
        retryFirst,
        complete,
      }),
    );

    await page.route(
      `**/api/commands/${issueCommands.regenerateTitle.name}`,
      async (route) => {
        expect(route.request().postDataJSON()).toEqual({
          threadId: issue.threadId,
        });
        ++regenerations;
        await regeneration.wait;
        await route.fulfill(failRead);
      },
    );
    await updated.click({ button: "right" });
    await clickClock(
      page.getByRole("menuitem", { name: "Regenerate title", exact: true }),
    );
    const requesting = page.getByText("Requesting a new issue title…", {
      exact: true,
    });
    const regenerationFirst = await expectVisibleAt(requesting);
    await expect(updated).toBeVisible();
    regeneration.release();
    const regenerationFailed = await expectVisibleAt(
      page.getByText("Couldn't regenerate the issue title.", { exact: true }),
    );
    await expect(requesting).toBeHidden();
    await expect(updated).toBeVisible();
    expect(regenerations).toBe(1);
    console.log(
      JSON.stringify({
        flow: "issue-title-regenerate-request",
        first: regenerationFirst,
        failed: regenerationFailed,
      }),
    );
  } finally {
    failure.release();
    success.release();
    regeneration.release();
    await owner.close();
  }
});
