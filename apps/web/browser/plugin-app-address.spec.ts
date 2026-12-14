import { randomUUID } from "node:crypto";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands } from "@work-system/protocol/conversations";
import { pluginCommands } from "@work-system/protocol/plugins";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

// The screen reports which entrypoint the host opened and its path.
const guest = `<!doctype html><meta charset="utf-8"><main>Connecting</main><script>
const send = (message) => parent.postMessage({jsonrpc: "2.0", ...message}, "*");
let hostContext = {};
addEventListener("message", ({source, data}) => {
  if (source !== parent || !data) return;
  if (data.id === 1 && data.result) {
    send({method: "ui/notifications/initialized"});
    hostContext = data.result.hostContext;
  }
  if (data.method === "ui/notifications/host-context-changed") {
    hostContext = {...hostContext, ...data.params};
  }
  if (hostContext["work-system/context"]) {
    document.querySelector("main").textContent =
      (hostContext["work-system/context"].threadId ? "Thread screen" : "Global screen") +
      " at " + hostContext["openai/deepLink"];
  }
  if (data.method === "ui/resource-teardown") send({id: data.id, result: {}});
});
send({id: 1, method: "ui/initialize", params: {protocolVersion: "2026-01-26",
  appInfo: {name: "Address fixture", version: "1.0.0"}, appCapabilities: {}}});
</script>`;

const pluginId = randomUUID();
const releaseId = randomUUID();
const resource = "ui://address/screen";
const csp = { connectDomains: [], resourceDomains: [], frameDomains: [] };

async function wirePlugin(page: Page) {
  const session = await invoke(page.request, accountCommands.getSession, {});
  const item = {
    id: pluginId,
    name: "release-notes",
    displayName: "Release notes",
    version: "1.0.0",
    description: "Address fixture",
    icon: null,
    fileTypes: [],
    menu: [],
    entrypoints: [
      { type: "global", toolName: null, resourceUri: resource },
      { type: "thread", toolName: null, resourceUri: resource },
    ],
    envKeys: [],
    skillCount: 0,
    csp,
    runOn: null,
    status: "enabled",
    addedBy: session.member.id,
    builtIn: false,
    source: "project",
    canManage: false,
    activeReleaseId: releaseId,
    latestReleaseId: releaseId,
    updateAvailable: false,
  };
  await page.route("**/api/commands/plugin.*", async (route) => {
    const name = new URL(route.request().url()).pathname.split("/").at(-1);
    const input = route.request().postDataJSON();
    switch (name) {
      case pluginCommands.list.name:
        return route.fulfill({ json: { plugins: [item] } });
      case pluginCommands.get.name:
        return route.fulfill({
          json: { ...item, skills: [], tools: [], releases: [] },
        });
      case pluginCommands.open.name:
        return route.fulfill({
          json: {
            viewId: randomUUID(),
            pluginId,
            releaseId,
            entrypoint: input.entrypoint,
            toolName: null,
            input: {},
            result: null,
            csp,
            resource: { uri: resource, mimeType: "text/html", text: guest },
            hostContext: {
              workspace: session.workspace,
              member: session.member,
              path: input.path ?? "/",
              threadId: input.threadId,
            },
          },
        });
      case pluginCommands.viewStatus.name:
        return route.fulfill({
          json: {
            state: "active",
            writable: false,
            canComment: false,
            attachment: false,
          },
        });
      case pluginCommands.closeView.name:
        return route.fulfill({ json: { ok: true } });
      default:
        return route.fallback();
    }
  });
}

async function captureWidths(page: Page, info: TestInfo, name: string) {
  for (const width of [1424, 710, 784]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: info.outputPath(`${name}-${width}.png`) });
  }
  await page.setViewportSize({ width: 1424, height: 900 });
}

test("07 PE-02: Global, Thread and details addresses survive a reload and browser history", async ({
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
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const page = await owner.newPage();
    await wirePlugin(page);
    const list = await owner.request.post("/api/commands/channel.list", {
      data: { joinedOnly: true },
    });
    expect(list.status()).toBe(200);
    const channelId = (await list.json()).find(
      (channel: { isDefault: boolean }) => channel.isDefault,
    ).id;
    const root = await invoke(
      owner.request,
      conversationCommands.createThread,
      { channelId, body: "Address parent" },
    );
    const screen = page
      .locator('iframe[title="Release notes"]')
      .last()
      .contentFrame()
      .locator('iframe[title="Plugin content"]')
      .contentFrame()
      .getByRole("main");
    const path = () => new URL(page.url()).pathname;
    const activeTabName = page
      .locator('[data-slot="tab"][data-state="active"]')
      .getByText("Release notes", { exact: true });

    const globalPath = "/apps/release-notes/deals/7";
    await page.goto(globalPath);
    await expect(screen).toHaveText("Global screen at /deals/7");
    expect(path()).toBe(globalPath);
    await page.reload();
    await expect(screen).toHaveText("Global screen at /deals/7");
    expect(path()).toBe(globalPath);
    await expect(activeTabName).toBeVisible();
    await captureWidths(page, info, "global");

    const threadPath = `/threads/${root.id}/apps/release-notes`;
    await page.goto(threadPath);
    await expect(screen).toHaveText("Thread screen at /");
    expect(path()).toBe(threadPath);
    await page.reload();
    await expect(screen).toHaveText("Thread screen at /");
    expect(path()).toBe(threadPath);
    await expect(activeTabName).toBeVisible();
    await captureWidths(page, info, "thread");

    const detailsPath = "/apps/release-notes/details";
    await page.goto(detailsPath);
    const details = page.getByRole("tab", { name: "Releases", exact: true });
    await expect(details).toBeVisible();
    expect(path()).toBe(detailsPath);
    await page.reload();
    await expect(details).toBeVisible();
    expect(path()).toBe(detailsPath);
    await captureWidths(page, info, "details");

    // Browser back and forward step through the focused frame's own history
    // (02 S-16). Open shows the Global screen in a new tab, and the screen
    // then moves to another path in that same frame (07 PE-02). The page was
    // reloaded above, so the first back also covers entries made before it.
    await page.getByRole("button", { name: "Open", exact: true }).click();
    await expect(screen).toHaveText("Global screen at /");
    expect(path()).toBe("/apps/release-notes");
    const guest = await page
      .locator('iframe[title="Release notes"]')
      .last()
      .contentFrame()
      .locator('iframe[title="Plugin content"]')
      .elementHandle()
      .then((element) => element?.contentFrame());
    if (!guest) throw new Error("Missing plugin screen.");
    await guest.evaluate(() =>
      parent.postMessage(
        {
          jsonrpc: "2.0",
          id: 2,
          method: "work-system/navigate",
          params: { path: "/deals/9" },
        },
        "*",
      ),
    );
    const innerPath = "/apps/release-notes/deals/9";
    await expect.poll(path).toBe(innerPath);
    await expect(screen).toHaveText("Global screen at /deals/9");
    // The workspace answers popstate with its own history.go() to keep the
    // browser steps around the current entry, so Playwright's goBack and
    // goForward wait for a load that never comes. Move through history the
    // way a user does and wait for the address instead.
    const atHistoryPath = (pathname: string) =>
      page.waitForFunction(
        (expected) =>
          location.pathname === expected && history.state?.workspaceStep === 0,
        pathname,
      );
    const back = () => page.evaluate(() => history.back());
    const forward = () => page.evaluate(() => history.forward());
    await back();
    await atHistoryPath("/apps/release-notes");
    await expect(screen).toHaveText("Global screen at /");
    await forward();
    await atHistoryPath(innerPath);
    await back();
    await atHistoryPath("/apps/release-notes");
    await page.reload();
    await expect(screen).toHaveText("Global screen at /");
    expect(path()).toBe("/apps/release-notes");
    await forward();
    await atHistoryPath(innerPath);
    await expect(screen).toBeVisible();
  } finally {
    await owner.close();
    await member.close();
  }
});
