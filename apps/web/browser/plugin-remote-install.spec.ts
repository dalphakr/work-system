import { expect, type Locator, type Page } from "@playwright/test";
import { pluginCommands as c } from "@work-system/protocol/plugins";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import {
  captureWidths,
  clickClock,
  expectVisibleAt,
  failRead,
  gate,
} from "./loading-feedback";
import { mockPluginDirectory } from "./plugin-install";
import { providerConsent, serviceOrigin, test } from "./remote-mcp/provider";

async function connect(page: Page, button: Locator) {
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    button.click(),
  ]);
  await expect(popup.getByRole("link", { name: "Authorize" })).toBeVisible();
  return popup;
}
async function approve(page: Page, button: Locator) {
  const popup = await connect(page, button);
  await popup
    .getByRole("link", { name: "Authorize" })
    .click({ noWaitAfter: true });
}
async function openDetails(page: Page) {
  await page.getByRole("button", { name: "Custom Apps", exact: true }).click();
  const row = page
    .locator('[data-slot="custom-apps-item"]')
    .getByRole("button", { name: "Team notes", exact: true });
  await row.click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "Plugin details", exact: true })
    .click();
}
test("remote MCP authorization is personal through installation, disconnect and reconnect", async ({
  browser,
  provider,
  workspaceURL,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
    viewport: { width: 1424, height: 900 },
  });
  const rejectDisconnect = gate();
  const allowDisconnect = gate();
  const allowSignIn = gate();
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    await providerConsent(owner, provider, workspaceURL, "owner");
    await providerConsent(member, provider, workspaceURL, "member");
    const page = await member.newPage();
    await mockPluginDirectory(page);
    const url = `${serviceOrigin}/private`;
    await page.goto("/");
    await page
      .getByRole("button", { name: "Custom Apps", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Add to Apps", exact: true })
      .click();
    await page
      .getByRole("menuitem", { name: "Add plugin…", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    const remote = dialog.getByRole("tab", { name: "MCP server" });
    await remote.click();
    await dialog.getByLabel("Server URL").fill(url);
    await dialog.getByRole("tab", { name: "Browse plugins" }).click();
    await expect(dialog.getByText("No plugins available")).toBeVisible();
    await remote.click();
    await expect(dialog.getByLabel("Server URL")).toHaveValue(url);
    await dialog.getByRole("button", { name: "Continue", exact: true }).click();
    await dialog.getByLabel("Name", { exact: true }).fill("team-notes");
    await dialog.getByRole("button", { name: "Continue", exact: true }).click();
    const add = dialog.getByRole("button", { name: "Add", exact: true });
    const start = dialog.getByRole("button", { name: "Connect", exact: true });
    await expect(dialog.getByRole("tablist")).toHaveCount(0);
    await expect(add).toBeDisabled();
    const canceled = await connect(page, start);
    await canceled.close();
    await expect(add).toBeDisabled();
    await approve(page, start);
    await expect(dialog.getByText("Connected", { exact: true })).toBeVisible();
    await expect(add).toBeEnabled();
    await page.screenshot({
      path: info.outputPath("remote-add-without-account-label.png"),
    });
    const adding = page.waitForResponse((r) =>
      r.url().endsWith("/api/commands/plugin.add"),
    );
    await add.click();
    const reply = await adding;
    expect(reply.ok()).toBe(true);
    const { id: pluginId } = c.add.output.parse(await reply.json());
    await expect(dialog).toBeHidden();
    const address =
      "/#/plugin-details/" +
      encodeURIComponent(JSON.stringify(["installed", pluginId]));
    await page.goto(address);
    const other = await owner.newPage();
    await other.goto("/");
    await openDetails(other);
    const mine = page
      .locator('[data-slot="plugin-details-group"]')
      .filter({ hasText: "Connection" });
    const theirs = other
      .locator('[data-slot="plugin-details-group"]')
      .filter({ hasText: "Connection" });
    await expect(mine.getByText("Connected", { exact: true })).toBeVisible();
    await expect(
      theirs.getByText("Not connected", { exact: true }),
    ).toBeVisible();
    await approve(
      other,
      theirs.getByRole("button", { name: "Connect", exact: true }),
    );
    await expect(
      theirs.getByText("Connected as owner", { exact: true }),
    ).toBeVisible();
    let disconnects = 0;
    await page.route("**/api/commands/plugin.disconnect", async (route) => {
      if (++disconnects === 1) {
        await rejectDisconnect.wait;
        await route.fulfill(failRead);
      } else {
        await allowDisconnect.wait;
        await route.continue();
      }
    });
    const disconnect = mine.getByRole("button", {
      name: "Disconnect",
      exact: true,
    });
    const disconnecting = page
      .locator('[data-slot="toast"]:not([data-ending-style])')
      .getByText("Disconnecting…", { exact: true });
    await clickClock(disconnect);
    const disconnectFirst = await expectVisibleAt(disconnecting);
    await disconnect.click();
    await captureWidths(page, info, "remote-disconnect-loading");
    expect(disconnects).toBe(1);
    rejectDisconnect.release();
    const disconnectFailed = await expectVisibleAt(
      page.getByText("QA request failed.", { exact: true }),
    );
    await expect(mine.getByText("Connected", { exact: true })).toBeVisible();
    await clickClock(disconnect);
    const disconnectRetry = await expectVisibleAt(disconnecting);
    allowDisconnect.release();
    const disconnectComplete = await expectVisibleAt(
      mine.getByText("Not connected", { exact: true }),
    );
    await expect(disconnecting).toHaveCount(0);
    expect(disconnects).toBe(2);
    console.log(
      JSON.stringify({
        flow: "disconnect-mcp",
        disconnectFirst,
        disconnectFailed,
        disconnectRetry,
        disconnectComplete,
      }),
    );
    await other.reload();
    await expect(
      theirs.getByText("Connected as owner", { exact: true }),
    ).toBeVisible();
    expect(
      (await invoke(member.request, c.get, { pluginId })).connection,
    ).toEqual({ connected: false, accountLabel: null });
    await other.screenshot({
      path: info.outputPath("remote-other-account-still-connected.png"),
    });
    await page.route(
      "**/api/commands/plugin.connect",
      async (route) => {
        await allowSignIn.wait;
        await route.continue();
      },
      { times: 1 },
    );
    const popup = page.waitForEvent("popup");
    const reconnect = page.waitForRequest((r) =>
      r.url().endsWith("/api/commands/plugin.connect"),
    );
    const connectButton = mine.getByRole("button", {
      name: "Connect",
      exact: true,
    });
    await clickClock(connectButton);
    const opening = page.getByText("Opening sign-in…", { exact: true });
    const connectFirst = await expectVisibleAt(opening);
    allowSignIn.release();
    expect((await reconnect).postDataJSON()).toEqual({ pluginId });
    await (await popup)
      .getByRole("link", { name: "Authorize" })
      .click({ noWaitAfter: true });
    const connectComplete = await expectVisibleAt(
      mine.getByText("Connected", { exact: true }),
    );
    await expect(opening).toHaveCount(0);
    console.log(
      JSON.stringify({ flow: "connect-mcp", connectFirst, connectComplete }),
    );
    expect(
      (await invoke(member.request, c.get, { pluginId })).connection,
    ).toEqual({ connected: true, accountLabel: null });
    expect(
      (await invoke(owner.request, c.get, { pluginId })).connection,
    ).toEqual({ connected: true, accountLabel: "owner" });
    await page.screenshot({
      path: info.outputPath("remote-member-reconnected.png"),
    });
  } finally {
    rejectDisconnect.release();
    allowDisconnect.release();
    allowSignIn.release();
    await member.close();
    await owner.close();
  }
});
