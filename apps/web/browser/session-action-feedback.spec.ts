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

test("ending one session shows only its progress and retry removes only that session", async ({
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
  const firstDevice = await browser.newContext({ baseURL: workspaceURL });
  const secondDevice = await browser.newContext({ baseURL: workspaceURL });
  const fail = gate();
  const retry = gate();
  const endOthers = gate();
  try {
    const { ownerPassword } = await setupAccounts(
      owner.request,
      member.request,
      modelProvider,
    );
    for (const [context, deviceName] of [
      [firstDevice, "QA office Mac"],
      [secondDevice, "QA home Mac"],
    ] as const) {
      await invoke(context.request, accountCommands.signIn, {
        email: "owner@example.test",
        password: ownerPassword,
        client: "desktop",
        deviceName,
      });
    }
    const listSessions = async () =>
      (await invoke(owner.request, settingsCommands.sessions, {})).sessions;
    const officeId = (await listSessions()).find(
      (session) => session.deviceName === "QA office Mac",
    )?.id;
    if (!officeId) throw Error("Office session is missing");

    const page = await owner.newPage();
    const requests: unknown[] = [];
    await page.route(
      `**/api/commands/${settingsCommands.endSession.name}`,
      async (route) => {
        const input = route.request().postDataJSON();
        requests.push(input);
        if (requests.length === 1) {
          await fail.wait;
          await route.abort("failed");
        } else {
          await (input.others ? endOthers : retry).wait;
          await route.continue();
        }
      },
    );
    await page.goto("/");
    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: /^Settings(?:\s|$)/ }).click();
    await page
      .getByRole("navigation", { name: "Settings" })
      .getByRole("button", { name: "Sessions", exact: true })
      .click();
    const row = (device: string) =>
      page
        .locator('[data-slot="item"]')
        .filter({ has: page.getByText(device, { exact: true }) });
    const office = row("QA office Mac");
    const home = row("QA home Mac");
    const signOut = (device: typeof office) =>
      device.getByRole("button", { name: /^Sign out QA (office|home) Mac$/ });
    const all = page.getByRole("button", {
      name: "Sign out of all other sessions",
      exact: true,
    });
    const busy = (button: typeof all) =>
      button.and(page.locator('[aria-busy="true"]'));
    await clickClock(signOut(office));
    const first = await expectVisibleAt(busy(signOut(office)));
    await expect(signOut(home)).toBeDisabled();
    await expect(all).toBeDisabled();
    await expect(busy(signOut(home))).toHaveCount(0);
    await expect(busy(all)).toHaveCount(0);
    expect(await listSessions()).toHaveLength(3);

    fail.release();
    const tryAgain = page.getByRole("button", {
      name: "Try again",
      exact: true,
    });
    const failed = await expectVisibleAt(tryAgain);
    await expect(signOut(office)).toBeEnabled();
    await clickClock(tryAgain);
    const retryFirst = await expectVisibleAt(busy(signOut(office)));
    await captureWidths(page, info, "session-sign-out");
    retry.release();
    await expect(office).toHaveCount(0);
    await expect(signOut(home)).toBeEnabled();
    const complete = await expectVisibleAt(signOut(home));
    expect((await listSessions()).map((session) => session.id)).not.toContain(
      officeId,
    );

    await clickClock(all);
    const allFirst = await expectVisibleAt(busy(all));
    await expect(signOut(home)).toBeDisabled();
    await expect(busy(signOut(home))).toHaveCount(0);
    endOthers.release();
    await expect(home).toHaveCount(0);
    await expect(all).toBeDisabled();
    const allComplete = await expectVisibleAt(all);
    const remaining = await listSessions();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.current).toBe(true);
    expect(requests).toEqual([
      { sessionId: officeId },
      { sessionId: officeId },
      { others: true },
    ]);
    console.log(
      JSON.stringify({
        flow: "session-sign-out",
        first,
        failed,
        retryFirst,
        complete,
        allFirst,
        allComplete,
      }),
    );
  } finally {
    fail.release();
    retry.release();
    endOthers.release();
    await Promise.all([
      owner.close(),
      member.close(),
      firstDevice.close(),
      secondDevice.close(),
    ]);
  }
});
