import { randomUUID } from "node:crypto";
import { expect, type Page, type WebSocketRoute } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { pluginCommands } from "@work-system/protocol/plugins";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

const guest = `<!doctype html><main></main><input aria-label="View state"><script>
const send = (message) => parent.postMessage({jsonrpc: "2.0", ...message}, "*");
addEventListener("message", ({source, data}) => {
  if (source !== parent || !data) return;
  if (data.id === 1 && data.result) send({method: "ui/notifications/initialized"});
  if (data.method === "ui/notifications/tool-input")
    document.querySelector("main").textContent = "Artifact " + data.params.arguments.version;
  if (data.method === "ui/resource-teardown") send({id: data.id, result: {}});
});
send({id: 1, method: "ui/initialize", params: {protocolVersion: "2026-01-26",
  appInfo: {name: "Release fixture", version: "1.0.0"}, appCapabilities: {}}});
</script>`;

test("an owner can restore an earlier release without replacing open frames and a member can only inspect it", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({ baseURL: workspaceURL });
  const pluginId = randomUUID();
  const releases = [2, 1].map((n) => ({
    id: randomUUID(),
    version: `${n}.0.0`,
    packageHash: String(n).repeat(64),
    source: "project",
    commitSha: String(n).repeat(40),
    createdAt: new Date(2026, 0, n).toISOString(),
  }));
  const [latest, previous] = releases;
  let active = latest;
  const activations: string[] = [];
  const subscribers = new Set<WebSocketRoute>();
  const opened: { viewId: string; releaseId: string }[] = [];
  const closed: string[] = [];
  const csp = { connectDomains: [], resourceDomains: [], frameDomains: [] };
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const ownerSession = await invoke(
      owner.request,
      accountCommands.getSession,
      {},
    );
    async function pluginFixture(page: Page) {
      const { member: identity, workspace } = await invoke(
        page.request,
        accountCommands.getSession,
        {},
      );
      const canManage = identity.role === "owner";
      await page.route("**/api/commands/plugin.*", async (route) => {
        const name = new URL(route.request().url()).pathname.split("/").pop();
        const item = {
          id: pluginId,
          name: "release-notes",
          displayName: "Release notes",
          version: active.version,
          description: "Release history fixture",
          icon: null,
          fileTypes: [],
          menu: [],
          entrypoints: [
            {
              type: "global",
              toolName: null,
              resourceUri: "ui://release/screen",
            },
          ],
          envKeys: [],
          skillCount: 0,
          csp,
          runOn: null,
          status: "enabled",
          addedBy: ownerSession.member.id,
          builtIn: false,
          source: "project",
          canManage,
          activeReleaseId: active.id,
          latestReleaseId: latest.id,
          updateAvailable: canManage && active.id !== latest.id,
        };
        const input = route.request().postDataJSON();
        switch (name) {
          case pluginCommands.list.name:
            return route.fulfill({ json: { plugins: [item] } });
          case pluginCommands.get.name:
            return route.fulfill({
              json: { ...item, skills: [], tools: [], releases },
            });
          case pluginCommands.activate.name: {
            if (!canManage)
              return route.fulfill({
                status: 403,
                json: { error: { code: "forbidden", message: "Owner only" } },
              });
            const next = releases.find(
              (release) => release.id === input.releaseId,
            );
            if (!next || input.pluginId !== pluginId)
              throw new Error("Unknown fixture release");
            activations.push(next.id);
            active = next;
            for (const ws of subscribers)
              ws.send(
                JSON.stringify({
                  sequence: 1000000 + activations.length,
                  type: "plugin.changed",
                  payload: { pluginId, releaseId: active.id },
                }),
              );
            return route.fulfill({ json: { pluginId, releaseId: active.id } });
          }
          case pluginCommands.open.name: {
            const grant = { viewId: randomUUID(), releaseId: active.id };
            opened.push(grant);
            return route.fulfill({
              json: {
                ...grant,
                pluginId,
                entrypoint: "global",
                toolName: null,
                input: { version: active.version },
                result: null,
                csp,
                resource: {
                  uri: "ui://release/screen",
                  mimeType: "text/html",
                  text: guest,
                },
                hostContext: { workspace, member: identity, path: "/" },
              },
            });
          }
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
            closed.push(input.viewId);
            return route.fulfill({ json: { ok: true } });
          default:
            return route.fallback();
        }
      });
    }
    const page = await owner.newPage();
    await page.routeWebSocket(/\/ws\?/, (ws) => {
      ws.connectToServer();
      subscribers.add(ws);
    });
    await pluginFixture(page);
    await page.goto("/");
    await page
      .getByRole("button", { name: "Custom Apps", exact: true })
      .click();
    const row = page
      .locator('[data-slot="custom-apps-item"]')
      .getByRole("button", { name: "Release notes", exact: true });
    await row.dblclick();
    const artifact = page
      .frameLocator('iframe[title="Release notes"]')
      .frameLocator('iframe[title="Plugin content"]')
      .getByRole("main");
    await expect(artifact).toHaveText("Artifact 2.0.0");
    const localState = page
      .frameLocator('iframe[title="Release notes"]')
      .frameLocator('iframe[title="Plugin content"]')
      .getByRole("textbox", { name: "View state" });
    await localState.fill("in progress");
    expect(subscribers.size).toBeGreaterThan(0);
    const initial = opened.at(-1);
    if (!initial) throw new Error("The initial view did not open");
    await row.click({ button: "right" });
    await page
      .getByRole("menuitem", { name: "Plugin details", exact: true })
      .click();
    await page.getByRole("tab", { name: "Releases", exact: true }).click();
    await page
      .getByRole("row")
      .filter({ hasText: "v1.0.0" })
      .getByRole("button", { name: "Restore", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Update", exact: true }),
    ).toBeVisible();
    expect(activations).toEqual([previous.id]);
    await page.screenshot({
      path: info.outputPath("owner-restored-release.png"),
    });
    const visitor = await member.newPage();
    await pluginFixture(visitor);
    await visitor.goto(
      "/#/plugin-details/" +
        encodeURIComponent(JSON.stringify(["installed", pluginId])),
    );
    await visitor.getByRole("tab", { name: "Releases", exact: true }).click();
    const history = visitor.getByRole("table");
    await expect(history.getByText(`v${previous.version}`)).toBeVisible();
    await expect(history.getByText("Active")).toBeVisible();
    await expect(
      visitor.getByRole("button", { name: /^(Restore|Update|Disable|Remove)/ }),
    ).toHaveCount(0);
    await visitor.screenshot({
      path: info.outputPath("member-release-history.png"),
    });
    await page
      .locator(".ws-top .ws-tab")
      .getByRole("button", { name: "Release notes", exact: true })
      .first()
      .click();
    await expect(artifact).toBeVisible();
    await expect(artifact).toHaveText("Artifact 2.0.0");
    await expect(
      page.getByText("A new version of Release notes is available."),
    ).toBeVisible();
    await expect(localState).toHaveValue("in progress");
    expect(closed).not.toContain(initial.viewId);
    expect(opened.at(-1)).toEqual(initial);
    await page.screenshot({
      path: info.outputPath("retained-release-frame.png"),
    });
    await page.getByRole("button", { name: "Reload", exact: true }).click();
    await expect(artifact).toHaveText("Artifact 1.0.0");
    expect(opened.at(-1)?.releaseId).toBe(previous.id);
    await expect.poll(() => closed).toContain(initial.viewId);
  } finally {
    await owner.close();
    await member.close();
  }
});
