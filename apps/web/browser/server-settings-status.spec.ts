import { randomUUID } from "node:crypto";
import { expect, type Locator } from "@playwright/test";
import { test } from "../../../tests/e2e/workspace";

const running = {
  status: "running",
  lanEnabled: true,
  lanNameOrigin: "http://studio-mac.local:43123",
  lanIpOrigins: ["http://192.168.0.24:43123"],
  publicAddress: null,
  shareOrigin: "http://studio-mac.local:43123",
};

test("Settings › Server shows Running, the LAN addresses and a retry when no address exists (02 A-60, A-61)", async ({
  workspaceURL,
  page,
  modelProvider,
}, info) => {
  const send = async (command: string, input: Record<string, unknown>) => {
    const response = await page.request.post(
      `${workspaceURL}/api/commands/${command}`,
      { data: input },
    );
    expect(response.status(), command).toBe(200);
  };
  await send("setup.createOwner", {
    workspaceName: "Server settings",
    name: "Owner",
    email: "server-settings@example.test",
    password: randomUUID(),
  });
  await send("workspace_model.set", {
    baseUrl: modelProvider.url,
    modelId: "integration-model",
    alias: "Fixture",
    apiKey: modelProvider.key,
  });
  // The browser plays the integrated app's host Mac. The sharing answer comes from the desktop host, so it is stubbed.
  await page.addInitScript((origin) => {
    Object.assign(window, {
      workSystemWorkspaces: {
        origin,
        isIntegratedServer: true,
        hostRequestHeaders: async () => ({}),
        manage: async () => {},
        select: async () => {},
        remove: async () => {},
      },
      // The desktop app's server controls. The first restart fails so the error state can be seen.
      workSystemServer: {
        available: async () => true,
        restart: async () => {
          const calls =
            (window as unknown as { restarts?: number }).restarts ?? 0;
          (window as unknown as { restarts?: number }).restarts = calls + 1;
          if (calls === 0) throw Error("The built-in server didn't start.");
        },
        openLog: async () => {
          (window as unknown as { logOpened?: boolean }).logOpened = true;
        },
      },
    });
  }, workspaceURL);
  let settings: Record<string, unknown> = running;
  let reads = 0;
  await page.route("**/api/commands/server.getNetworkSettings", (route) => {
    reads += 1;
    return route.fulfill({ json: settings });
  });

  await page.goto(workspaceURL);
  await expect(
    page.getByRole("button", { name: "Workspace menu" }),
  ).toBeVisible();
  const openServer = async () => {
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("work-system:open-settings", {
          detail: { section: "workspace-server" },
        }),
      ),
    );
    const dialog = page.getByRole("dialog", { name: "Settings" });
    await expect(
      dialog.getByRole("region", { name: "Server settings" }),
    ).toBeVisible();
    return dialog;
  };

  const expectAddresses = async (dialog: Locator) => {
    const addresses = dialog.getByRole("textbox", {
      name: "Local network address",
    });
    await expect(addresses).toHaveCount(2);
    await expect(addresses.nth(0)).toHaveValue(running.lanNameOrigin);
    await expect(addresses.nth(1)).toHaveValue(running.lanIpOrigins[0]);
  };

  for (const width of [1424, 710, 784] as const) {
    await page.setViewportSize({ width, height: 900 });
    const dialog = await openServer();
    await expect(
      dialog.getByText("Server status", { exact: true }),
    ).toBeVisible();
    await expect(dialog.getByText("Running", { exact: true })).toBeVisible();
    await expectAddresses(dialog);
    await expect(dialog.getByText(/If a teammate can't connect/)).toBeVisible();
    await page.waitForTimeout(200);
    await page.screenshot({
      path: info.outputPath(`server-running-${width}.png`),
    });
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }

  settings = {
    ...running,
    lanEnabled: false,
    lanNameOrigin: null,
    lanIpOrigins: [],
  };
  await page.setViewportSize({ width: 710, height: 900 });
  const dialog = await openServer();
  await expect(
    dialog.getByText("No local network address", { exact: true }),
  ).toBeVisible();
  await expect(dialog.getByText(/If a teammate can't connect/)).toHaveCount(0);
  await page.waitForTimeout(200);
  await page.screenshot({ path: info.outputPath("server-no-address-710.png") });
  settings = running;
  const before = reads;
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expectAddresses(dialog);
  expect(reads).toBeGreaterThan(before);
  await expect(
    dialog.getByText("No local network address", { exact: true }),
  ).toHaveCount(0);

  await dialog.getByRole("button", { name: "Restart server" }).click();
  const confirm = page.getByRole("alertdialog", {
    name: "Restart the server?",
  });
  await expect(
    confirm.getByText(/Everyone connected, including teammates/),
  ).toBeVisible();
  await page.waitForTimeout(200);
  await page.screenshot({
    path: info.outputPath("server-restart-confirm-710.png"),
  });
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
  expect(
    await page.evaluate(
      () => (window as unknown as { restarts?: number }).restarts,
    ),
  ).toBeUndefined();

  await dialog.getByRole("button", { name: "Restart server" }).click();
  await confirm.getByRole("button", { name: "Restart server" }).click();
  const failure = dialog.getByRole("alert");
  await expect(failure).toHaveText(
    /Couldn't restart the server\. The built-in server didn't start\./,
  );
  await page.waitForTimeout(200);
  await page.screenshot({
    path: info.outputPath("server-restart-failed-710.png"),
  });
  await failure.getByRole("button", { name: "View server log" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { logOpened?: boolean }).logOpened,
      ),
    )
    .toBe(true);
  const readsBeforeRestart = reads;
  await failure.getByRole("button", { name: "Try again" }).click();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  expect(
    await page.evaluate(
      () => (window as unknown as { restarts?: number }).restarts,
    ),
  ).toBe(2);
  await expect.poll(() => reads).toBeGreaterThan(readsBeforeRestart);

  // 02 A-61: Allow local network access appears when the server reports it.
  const lanCalls: boolean[] = [];
  await page.route("**/api/commands/server.setLanAccess", (route) => {
    const enabled = route.request().postDataJSON().enabled as boolean;
    lanCalls.push(enabled);
    settings = enabled
      ? { ...running, lanAccess: true }
      : {
          ...running,
          lanAccess: false,
          lanEnabled: false,
          lanNameOrigin: null,
          lanIpOrigins: [],
          shareOrigin: null,
        };
    return route.fulfill({ json: settings });
  });
  settings = { ...running, lanAccess: true };
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  for (const width of [1424, 710, 784] as const) {
    await page.setViewportSize({ width, height: 900 });
    const lanDialog = await openServer();
    const lanSwitch = lanDialog.getByRole("switch", {
      name: "Allow local network access",
    });
    await expect(lanSwitch).toBeChecked();
    await expectAddresses(lanDialog);
    if (width !== 710) {
      await page.keyboard.press("Escape");
      continue;
    }
    await lanSwitch.click();
    const lanConfirm = page.getByRole("alertdialog", {
      name: "Turn off local network access?",
    });
    await page.waitForTimeout(200);
    await page.screenshot({ path: info.outputPath("lan-off-confirm-710.png") });
    await lanConfirm.getByRole("button", { name: "Cancel" }).click();
    await expect(lanSwitch).toBeChecked();
    expect(lanCalls).toEqual([]);
    await lanSwitch.click();
    await lanConfirm.getByRole("button", { name: "Turn off" }).click();
    await expect(lanSwitch).not.toBeChecked();
    expect(lanCalls).toEqual([false]);
    await expect(
      lanDialog.getByText("Teammates on your local network can't connect."),
    ).toBeVisible();
    await expect(
      lanDialog.getByRole("textbox", { name: "Local network address" }),
    ).toHaveCount(0);
    await page.waitForTimeout(200);
    await page.screenshot({ path: info.outputPath("lan-off-710.png") });
    await lanSwitch.click();
    await expect(lanSwitch).toBeChecked();
    expect(lanCalls).toEqual([false, true]);
    await expectAddresses(lanDialog);
    await page.keyboard.press("Escape");
  }
});
