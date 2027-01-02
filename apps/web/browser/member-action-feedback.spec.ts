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

test("Members requires a current choice per project and keeps repair separate from reactivation", async ({
  browser,
  modelProvider,
  workspaceURL,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  const saving = gate();
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const { member: me } = await invoke(
      owner.request,
      accountCommands.getSession,
      {},
    );
    const { member: mina } = await invoke(
      peer.request,
      accountCommands.getSession,
      {},
    );
    const anna = {
      ...mina,
      id: "anna",
      name: "Anna",
      email: "anna@example.com",
    };
    const chris = {
      ...mina,
      id: "chris",
      name: "Chris Park",
      email: "chris@example.com",
    };
    const page = await owner.newPage();
    let active = true;
    let repaired = false;
    let reactivated = false;
    let reads = 0;
    const writes: unknown[] = [];
    const routeFor = (name: string) => `**/api/commands/${name}`;
    await page.route(routeFor(accountCommands.listMembers.name), (route) => {
      if (!route.request().postDataJSON().includeDeactivated)
        return route.continue();
      return route.fulfill({
        json: {
          members: [
            me,
            anna,
            { ...mina, active },
            {
              ...chris,
              active: reactivated,
              needsOwnerTransfer: repaired ? undefined : true,
            },
          ],
        },
      });
    });
    await page.route(
      routeFor(settingsCommands.deactivationPlan.name),
      (route) => {
        const { memberId } = route.request().postDataJSON();
        expect(memberId).toBe(active ? mina.id : chris.id);
        reads++;
        const website = {
          id: "web",
          identifier: "WEB",
          name: "Website",
          candidates: reads === 1 ? [anna] : [me],
        };
        const marketing = {
          id: "mkt",
          identifier: "MKT",
          name: "Campaigns",
          candidates: reads === 1 ? [] : [anna],
        };
        return route.fulfill({
          json: { projects: active ? [website, marketing] : [website] },
        });
      },
    );
    await page.route(
      routeFor(settingsCommands.deactivate.name),
      async (route) => {
        const input = route.request().postDataJSON();
        writes.push(input);
        await saving.wait;
        if (input.memberId === mina.id) active = false;
        else repaired = true;
        await route.fulfill({
          json: { ...(repaired ? chris : mina), active: false },
        });
      },
    );
    await page.route(routeFor(settingsCommands.reactivate.name), (route) => {
      expect(route.request().postDataJSON()).toEqual({ memberId: chris.id });
      reactivated = true;
      return route.fulfill({ json: { ...chris, active: true } });
    });
    await page.goto("/#/members");
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const count = page
      .locator('[data-slot="members-screen"] [data-slot="tabs-counter"]')
      .first();
    const choose = async (project: string, email: string) => {
      await page.locator(`[data-project="${project}"] button`).click();
      await page.getByPlaceholder("Search by name or email").fill(email);
      await page.getByRole("option").filter({ hasText: email }).click();
    };
    await expect(count).toHaveText("3");
    expect(reads).toBe(0);
    await button(`More actions for ${mina.name}`).click();
    await page.getByRole("menuitem", { name: "Deactivate" }).click();
    const submit = button("Reassign and deactivate");
    await expect(submit).toBeDisabled();
    await choose("web", anna.email);
    await expect(page.getByText("No eligible members")).toBeVisible();
    await expect(submit).toBeDisabled();
    await button("Refresh").click();
    await expect(
      page.getByText(
        "That member is no longer eligible. Choose another owner.",
      ),
    ).toBeVisible();
    await choose("web", me.email);
    await expect(submit).toBeDisabled();
    await choose("mkt", anna.email);
    await captureWidths(page, info, "members-reassign-and-deactivate");
    await submit.click();
    await expect(submit).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(button("Cancel")).toBeDisabled();
    saving.release();
    await expect(count).toHaveText("2");
    await page.getByRole("tab", { name: /^Deactivated/ }).click();
    const repair = button("Reassign projects for Chris Park");
    await expect(button(`Reassign projects for ${mina.name}`)).toHaveCount(0);
    await repair.click();
    await expect(
      page.getByText("Chris Park will stay deactivated."),
    ).toBeVisible();
    await expect(button("Reassign projects")).toBeDisabled();
    await choose("web", me.email);
    await button("Reassign projects").click();
    await expect(repair).toHaveCount(0);
    await expect(count).toHaveText("2");
    await button("Reactivate Chris Park").click();
    await expect(count).toHaveText("3");
    await expect(button("Reactivate Chris Park")).toHaveCount(0);
    expect(writes).toEqual([
      {
        memberId: mina.id,
        expectedActive: true,
        projectOwners: [
          { projectId: "web", memberId: me.id },
          { projectId: "mkt", memberId: anna.id },
        ],
      },
      {
        memberId: chris.id,
        expectedActive: false,
        projectOwners: [{ projectId: "web", memberId: me.id }],
      },
    ]);
  } finally {
    saving.release();
    await peer.close();
    await owner.close();
  }
});
