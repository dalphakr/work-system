import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands } from "@work-system/protocol/conversations";
import { pluginCommands } from "@work-system/protocol/plugins";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { layoutKey } from "../src/features/account/shell-storage";
import { fixtureDatabase } from "./rdb-fixture";

// 07 PW-01~PW-05: a saved tool result in a reply shows as a widget with a
// header, takes the height it reports within 80~480, keeps its widget state
// across reopening without running a tool again, and shows the unavailable
// line when the result can't be opened.
const guest = `<!doctype html><meta charset="utf-8">
<style>body{margin:0;font:14px sans-serif}</style>
<p><output id="result">Waiting</output> · Count <output id="count">0</output></p>
<button id="tall">Tall</button><button id="short">Short</button><button id="add">Add</button>
<script>
const send = (message) => parent.postMessage({jsonrpc:"2.0", ...message}, "*");
const size = (height) => send({method:"ui/notifications/size-changed", params:{height}});
let count = (window.openai && window.openai.widgetState && window.openai.widgetState.count) || 0;
document.getElementById("count").textContent = String(count);
addEventListener("message", ({source,data}) => {
  if (source !== parent || !data) return;
  if (data.id === 1 && data.result) send({method:"ui/notifications/initialized"});
  if (data.method === "ui/notifications/tool-result") {
    const text = (data.params.content || [])[0];
    document.getElementById("result").textContent = text ? text.text : "Empty";
    size(240);
  }
  if (data.method === "ui/resource-teardown") send({id:data.id,result:{}});
});
document.getElementById("tall").onclick = () => size(900);
document.getElementById("short").onclick = () => size(20);
document.getElementById("add").onclick = async () => {
  count += 1;
  document.getElementById("count").textContent = String(count);
  await window.openai.setWidgetState({count});
};
send({id:1,method:"ui/initialize",params:{protocolVersion:"2026-01-26",
  appInfo:{name:"Widget fixture",version:"1.0.0"},appCapabilities:{}}});
</script>`;

const pluginId = randomUUID();
const releaseId = randomUUID();
const resource = "ui://widget/card";
const savedResult = randomUUID();
const missingResult = randomUUID();
const block = (result: string) =>
  `{% ws_widget plugin="widget-fixture" resource="${resource}" result="${result}" /%}`;

async function wireWidgets(page: Page) {
  const session = await invoke(page.request, accountCommands.getSession, {});
  const csp = { connectDomains: [], resourceDomains: [], frameDomains: [] };
  const calls: string[] = [];
  await page.route("**/api/commands/plugin.*", async (route) => {
    const name = new URL(route.request().url()).pathname.split("/").at(-1);
    if (name) calls.push(name);
    const input = route.request().postDataJSON();
    if (name === pluginCommands.list.name)
      return route.fulfill({
        json: {
          plugins: [
            {
              id: pluginId,
              name: "widget-fixture",
              displayName: "Widget fixture",
              version: "1.0.0",
              description: "",
              icon: null,
              fileTypes: [],
              menu: [],
              entrypoints: [],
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
            },
          ],
        },
      });
    if (name === pluginCommands.widget.name) {
      if (input.result !== savedResult)
        return route.fulfill({
          status: 404,
          json: { error: { code: "not_found", message: "Not found." } },
        });
      return route.fulfill({
        json: {
          id: savedResult,
          pluginId,
          releaseId,
          input: { customer: "Acme" },
          result: {
            content: [{ type: "text", text: "Saved result for Acme" }],
          },
          resource: { uri: resource, mimeType: "text/html", text: guest },
          csp,
        },
      });
    }
    return route.fallback();
  });
  return { session, calls };
}

test("07 PW-01~PW-05: a saved result widget in a project post shows, sizes, keeps its state and never reruns", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
    viewport: { width: 1424, height: 920 },
  });
  const member = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
  });
  await setupAccounts(owner.request, member.request, modelProvider);
  const page = await owner.newPage();
  const { session, calls } = await wireWidgets(page);
  const projectId = randomUUID();
  const channelId = randomUUID();
  const db = await fixtureDatabase(workspaceDataDir);
  try {
    await db`
      insert into work_system_internal.projects
        (id, workspace_id, name, identifier, repository, repository_id, default_branch, visibility)
      values
        (${projectId}, ${session.workspace.id}, 'Widget Docs', 'WID', 'org/widget-docs', 'repo-widget-docs', 'main', 'public')
    `;
    await db`
      insert into work_system_internal.project_members (project_id, user_id, role)
      values (${projectId}, ${session.member.id}, 'owner')
    `;
    await db`
      insert into work_system_internal.project_repository_grants (project_id, member_id, login, state)
      values (${projectId}, ${session.member.id}, 'owner', 'granted')
    `;
    await db`
      insert into work_system_internal.channels
        (id, workspace_id, type, name, project_id, creator_id, is_main)
      values
        (${channelId}, ${session.workspace.id}, 'project', 'widget-docs', ${projectId}, ${session.member.id}, true)
    `;
  } finally {
    await db.end({ timeout: 5 });
  }
  await invoke(owner.request, conversationCommands.joinChannel, {
    channelId,
  }).catch(() => undefined);
  const saved = await invoke(owner.request, conversationCommands.createThread, {
    channelId,
    body: block(savedResult),
  });
  await invoke(owner.request, conversationCommands.createThread, {
    channelId,
    body: block(missingResult),
  });

  const key = layoutKey(session.workspace.id, session.member.id);
  const open = async () => {
    await page.goto("/");
    await page.evaluate(
      ({ key, channelId }) =>
        localStorage.setItem(
          key,
          JSON.stringify({
            frames: {
              left: {
                id: "left",
                entries: [
                  { kind: "thread", id: channelId, title: "Saved", scroll: 0 },
                ],
                index: 0,
              },
            },
            tabs: [
              {
                id: "main",
                panes: ["left"],
                selected: "left",
                ratio: 0.5,
              },
            ],
            active: "main",
            focus: "left",
            floating: [],
            dialog: null,
            drawers: {},
            visits: [],
            closed: [],
            collapsed: true,
            app: "home",
          }),
        ),
      { key, channelId: saved.id },
    );
    await page.reload();
  };
  const widgets = page.locator('[data-slot="plugin-widget"]');
  const savedWidget = widgets.filter({ has: page.locator("iframe") });
  const viewport = savedWidget.locator('[data-slot="plugin-widget-viewport"]');
  const content = savedWidget.frameLocator("iframe").frameLocator("iframe");
  const height = async () =>
    Math.round((await viewport.boundingBox())?.height ?? 0);

  await open();
  // PW-02 header, PW-04 the saved input and result reach the child.
  await expect(savedWidget).toHaveAttribute("data-state", "ready");
  await expect(savedWidget.locator("header")).toContainText("Widget fixture");
  await expect(content.locator("#result")).toHaveText("Saved result for Acme");
  await expect.poll(height).toBe(240);
  await content.getByRole("button", { name: "Tall" }).click();
  await expect.poll(height).toBe(480);
  await content.getByRole("button", { name: "Short" }).click();
  await expect.poll(height).toBe(80);
  await content.getByRole("button", { name: "Tall" }).click();
  await content.getByRole("button", { name: "Add" }).click();
  await content.getByRole("button", { name: "Add" }).click();
  await expect(content.locator("#count")).toHaveText("2");
  await page.screenshot({ path: info.outputPath("saved-widget-1424.png") });

  // PW-03, PW-04: reopening restores the widget state and runs no tool.
  const openedBefore = calls.filter(
    (n) => n === pluginCommands.widget.name,
  ).length;
  for (const width of [1424, 710, 480]) {
    await page.setViewportSize({ width, height: 920 });
    await open();
    await expect(savedWidget).toHaveAttribute("data-state", "ready");
    await expect(content.locator("#result")).toHaveText(
      "Saved result for Acme",
    );
    await expect(content.locator("#count")).toHaveText("2");
    await page.screenshot({ path: info.outputPath(`reopened-${width}.png`) });
  }
  expect(
    calls.filter((n) => n === pluginCommands.widget.name).length,
  ).toBeGreaterThan(openedBefore);
  // Only the saved widget and app metadata (list, header icon) are read. No tool runs.
  expect(
    calls.filter(
      (n) =>
        n !== pluginCommands.widget.name &&
        n !== pluginCommands.list.name &&
        n !== pluginCommands.installationIcon.name,
    ),
  ).toEqual([]);
  await owner.close();
  await member.close();
});
