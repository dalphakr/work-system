import { expect } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { settingsCommands } from "@work-system/protocol/account-settings";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import {
  captureWidths,
  clickClock,
  expectVisibleAt,
  gate,
} from "./loading-feedback";

test("changing a workspace role from the member row shows progress and retries", async ({
  browser,
  modelProvider,
  workspaceURL,
}, info) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
    viewport: { width: 1424, height: 900 },
  });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  const fail = gate();
  const succeed = gate();
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const identity = await invoke(peer.request, accountCommands.getSession, {});
    const page = await owner.newPage();
    let attempts = 0;
    await page.route(
      `**/api/commands/${settingsCommands.setRole.name}`,
      async (route) => {
        expect(route.request().postDataJSON()).toEqual({
          memberId: identity.member.id,
          role: "admin",
        });
        if (++attempts === 1) {
          await fail.wait;
          await route.abort("failed");
        } else {
          await succeed.wait;
          await route.continue();
        }
      },
    );
    await page.goto("/#/members");
    const row = page
      .getByRole("listitem")
      .filter({ hasText: "Invited Member" });
    const badge = row.getByText("Admin", { exact: true });
    const change = async () => {
      await row
        .getByRole("button", { name: "More actions for Invited Member" })
        .click();
      const menu = page.getByRole("menuitem", { name: "Change role" });
      await menu.hover();
      await expect(menu).toHaveAttribute("aria-expanded", "true");
      await clickClock(
        page.getByRole("menuitemradio", { name: "Admin", exact: true }),
      );
    };
    await change();
    const progress = row.getByRole("button", { name: "Changing role…" });
    const first = await expectVisibleAt(progress);
    const current = row.getByText("Member", { exact: true });
    const pending = row.getByRole("status");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(current).toBeVisible();
    await expect(pending).toHaveText("Changing role to Admin…");
    await expect(progress).toBeDisabled();
    await expect(badge).toHaveCount(0);
    await captureWidths(page, info, "members-changing-role");
    fail.release();
    const failed = await expectVisibleAt(
      page.getByText("Couldn't save this setting.", { exact: true }),
    );
    await expect(row.getByRole("alert")).toHaveText(
      "Couldn't change the role to Admin.",
    );
    await expect(current).toBeVisible();
    await clickClock(
      page.getByRole("button", { name: "Try again", exact: true }),
    );
    const retryFirst = await expectVisibleAt(progress);
    succeed.release();
    const complete = await expectVisibleAt(badge);
    await expect(pending).toHaveCount(0);
    await expect(row.getByRole("alert")).toHaveCount(0);
    await expect(current).toHaveCount(0);
    expect(attempts).toBe(2);
    console.log(
      JSON.stringify({
        flow: "member-role-change",
        first,
        failed,
        retryFirst,
        complete,
      }),
    );
  } finally {
    fail.release();
    succeed.release();
    await peer.close();
    await owner.close();
  }
});
