import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands } from "@work-system/protocol/conversations";
import { pluginCommands } from "@work-system/protocol/plugins";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { readFileBundle } from "../../local/src/file-bundle";
import { layoutKey } from "../src/features/account/shell-storage";
import { pluginLocation } from "../src/features/plugins/location";
import { test as projectTest } from "./home-project-fixture";
import { mockPluginDirectory } from "./plugin-install";

// 07 PB-08: a screen made for ChatGPT that uses only window.openai.
const board = String.raw`<!doctype html><meta charset="utf-8">
<output id="values">Waiting</output> <output id="saved"></output> <output id="tool"></output>
<button id="call">Call tool</button><button id="save">Save state</button><button id="modal">Open modal</button>
<script>
const openai = window.openai;
function show() {
  values.textContent = "input:" + openai.toolInput?.from + " rows:" + openai.toolOutput?.rows +
    " cursor:" + openai.toolResponseMetadata?.cursor + " mode:" + openai.displayMode + " theme:" + openai.theme;
  saved.textContent = "state:" + (openai.widgetState?.count ?? 0);
}
addEventListener("openai:set_globals", show);
show();
call.onclick = async () => {
  const result = await openai.callTool("search", { query: "Hanbit" });
  tool.textContent = "tool:" + result.structuredContent.found;
};
save.onclick = () =>
  openai.setWidgetState({ count: (openai.widgetState?.count ?? 0) + 1 }).then(show);
modal.onclick = () => openai.requestModal({ template: "ui://board/detail", params: { id: 7 } });
</script>`;
const detail = String.raw`<!doctype html><meta charset="utf-8"><output>Waiting</output><script>
addEventListener("openai:set_globals", () => {
  document.querySelector("output").textContent = "detail:" + window.openai.toolInput?.id;
});
</script>`;

const pluginId = randomUUID();
const releaseId = randomUUID();
const csp = { connectDomains: [], resourceDomains: [], frameDomains: [] };
// 07 PB-08 완료 조건 5: picks project files and uploads one, then fetches both.
const files = String.raw`<!doctype html><meta charset="utf-8">
<button id="pick">Pick files</button><button id="upload">Upload</button>
<output id="picked"></output> <output id="uploaded"></output>
<script>
const read = async (fileId) => {
  const { downloadUrl } = await window.openai.getFileDownloadUrl({ fileId });
  return (await fetch(downloadUrl)).text();
};
pick.onclick = async () => {
  const chosen = await window.openai.selectFiles();
  picked.textContent = chosen.length
    ? chosen.map((f) => f.fileName + " " + f.mimeType).join(",") + " " + (await read(chosen[0].fileId))
    : "none";
};
upload.onclick = async () => {
  const { fileId } = await window.openai.uploadFile(new File(["hello"], "note.txt", { type: "text/plain" }));
  uploaded.textContent = fileId.split("://")[0] + " " + (await read(fileId));
};
</script>`;
const project = {
  id: randomUUID(),
  name: "Project A",
  identifier: "PRA",
  repository: "acme/app",
  archived: false,
  defaultBranch: "main",
  visibility: "public",
  role: "member",
};

async function wireBoard(page: Page, screen = board) {
  const session = await invoke(page.request, accountCommands.getSession, {});
  const calls: { name: string; input: Record<string, unknown> }[] = [];
  await page.route("**/api/commands/plugin.*", async (route) => {
    const name =
      new URL(route.request().url()).pathname.split("/").at(-1) ?? "";
    const input = route.request().postDataJSON();
    calls.push({ name, input });
    if (name === pluginCommands.list.name)
      return route.fulfill({
        json: {
          plugins: [
            {
              id: pluginId,
              name: "board",
              displayName: "Board",
              version: "1.0.0",
              description: "",
              icon: null,
              fileTypes: [],
              menu: [],
              entrypoints: [
                {
                  type: "global",
                  toolName: "show_board",
                  resourceUri: "ui://board/main",
                },
              ],
              envKeys: [],
              skillCount: 0,
              csp,
              runOn: "server",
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
    if (name === pluginCommands.open.name) {
      const modal = input.modal;
      return route.fulfill({
        json: {
          viewId: randomUUID(),
          pluginId,
          releaseId,
          entrypoint: input.entrypoint,
          toolName: "show_board",
          input: modal ? modal.params : { from: "open" },
          result: modal
            ? null
            : {
                content: [],
                structuredContent: { rows: 3 },
                _meta: { cursor: "c1" },
              },
          csp,
          resource: modal
            ? {
                uri: modal.template,
                mimeType: "text/html+skybridge",
                text: detail,
              }
            : {
                uri: "ui://board/main",
                mimeType: "text/html+skybridge",
                text: screen,
              },
          hostContext: {
            workspace: session.workspace,
            member: session.member,
            path: "/",
          },
        },
      });
    }
    if (name === pluginCommands.callTool.name)
      return route.fulfill({
        json: { content: [], structuredContent: { found: true } },
      });
    if (name === pluginCommands.viewStatus.name)
      return route.fulfill({
        json: {
          state: "active",
          writable: false,
          canComment: false,
          attachment: false,
        },
      });
    if (name === pluginCommands.closeView.name)
      return route.fulfill({ json: { ok: true } });
    if (name === pluginCommands.selectFile.name)
      return route.fulfill({ json: { ok: true, mimeType: "text/markdown" } });
    if (name === pluginCommands.readResource.name)
      return route.fulfill({
        json: {
          contents: [
            {
              uri: input.uri,
              mimeType: "text/plain",
              text: String(input.uri).startsWith("ws-file://")
                ? "# Customers"
                : "hello",
            },
          ],
        },
      });
    return route.fallback();
  });
  return { session, calls };
}

async function openScreen(
  page: Page,
  session: { workspace: { id: string }; member: { id: string } },
) {
  const location = {
    ...pluginLocation({ pluginId, entrypoint: "global" }, "Board"),
    scroll: 0,
  };
  const state = {
    frames: { main: { id: "main", entries: [location], index: 0 } },
    tabs: [{ id: "tab", panes: ["main"], selected: "main", ratio: 0.5 }],
    active: "tab",
    focus: "main",
    floating: [],
    dialog: null,
    drawers: {},
    visits: [],
    closed: [],
    collapsed: true,
    app: "home",
  };
  await page.addInitScript(
    ({ key, state }) => {
      if (window.top !== window || sessionStorage.getItem("board-seeded"))
        return;
      sessionStorage.setItem("board-seeded", "1");
      localStorage.setItem(key, JSON.stringify(state));
    },
    { key: layoutKey(session.workspace.id, session.member.id), state },
  );
  await page.goto("/");
  return (frame: string) =>
    page
      .locator(frame)
      .frameLocator("iframe")
      .frameLocator('iframe[title="Plugin content"]');
}

test("07 PB-08: a window.openai-only screen reads its values, calls tools, keeps its state and opens a modal Drawer tab", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
    viewport: { width: 1424, height: 920 },
  });
  const member = await browser.newContext({ baseURL: workspaceURL });
  await setupAccounts(owner.request, member.request, modelProvider);
  const page = await owner.newPage();
  const { session, calls } = await wireBoard(page);
  const inner = await openScreen(page, session);
  const main = inner('[data-frame="main"]');
  await expect(main.locator("#values")).toHaveText(
    "input:open rows:3 cursor:c1 mode:fullscreen theme:light",
  );
  await main.getByRole("button", { name: "Call tool" }).click();
  await expect(main.locator("#tool")).toHaveText("tool:true");
  expect(
    calls.find((call) => call.name === pluginCommands.callTool.name)?.input,
  ).toMatchObject({ name: "search", arguments: { query: "Hanbit" } });
  await main.getByRole("button", { name: "Save state" }).click();
  await main.getByRole("button", { name: "Save state" }).click();
  await expect(main.locator("#saved")).toHaveText("state:2");
  await page.screenshot({ path: info.outputPath("board.png") });
  // The shell saves the state in the frame's history entry on this device.
  await expect
    .poll(() =>
      page.evaluate(
        (key) =>
          JSON.parse(localStorage.getItem(key) ?? "{}").frames?.main
            ?.entries?.[0]?.widgetState,
        layoutKey(session.workspace.id, session.member.id),
      ),
    )
    .toEqual({ count: 2 });

  // 07 PE-02: the screen's address names the installed app. Reloading at that
  // address restores the same one tab, and its history entry returns the state.
  expect(new URL(page.url()).pathname).toMatch(/^\/apps\/[^/]+$/);
  await page.reload();
  await expect(main.locator("#saved")).toHaveText("state:2");
  await expect(page.locator('[data-slot="tab"]')).toHaveCount(1);
  await page.screenshot({ path: info.outputPath("board-reloaded.png") });

  // Opening the app again restores the saved layout, and the same history
  // entry returns the saved state.
  await page.goto("/");
  await expect(main.locator("#values")).toHaveText(
    "input:open rows:3 cursor:c1 mode:fullscreen theme:light",
  );
  await expect(main.locator("#saved")).toHaveText("state:2");

  await main.getByRole("button", { name: "Open modal" }).click();
  const drawer = page.locator('[data-slot="drawer-tab"]');
  await expect(inner('[data-slot="drawer-tab"]').locator("output")).toHaveText(
    "detail:7",
  );
  expect(
    calls.findLast((call) => call.name === pluginCommands.open.name)?.input,
  ).toMatchObject({
    entrypoint: "global",
    modal: { template: "ui://board/detail", params: { id: 7 } },
  });
  await page.screenshot({ path: info.outputPath("modal-drawer.png") });
  await drawer.getByRole("button", { name: "Close", exact: true }).click();
  await expect(drawer).toHaveCount(0);
  await expect(main.locator("#saved")).toHaveText("state:2");
  await owner.close();
  await member.close();
});

test("07 PB-08: window.openai picks project files, uploads a file and downloads both", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
    viewport: { width: 1424, height: 920 },
  });
  const member = await browser.newContext({ baseURL: workspaceURL });
  await setupAccounts(owner.request, member.request, modelProvider);
  const page = await owner.newPage();
  const { session, calls } = await wireBoard(page, files);
  await page.route("**/api/commands/projects.list", (route) =>
    route.fulfill({ json: { projects: [project] } }),
  );
  await page.route("**/api/commands/projects.files.listTree", (route) =>
    route.fulfill({
      json: {
        paths: ["README.md", "docs/고객 현황.md", "docs/plan.md"],
        revision: "r1",
      },
    }),
  );
  await page.route("**/api/commands/projects.files.customTypes", (route) =>
    route.fulfill({ json: { types: [] } }),
  );
  const inner = await openScreen(page, session);
  const main = inner('[data-frame="main"]');

  await page.route(
    "**/api/commands/projects.files.listTree",
    (route) => route.fulfill({ status: 503, json: {} }),
    { times: 1 },
  );
  await main.getByRole("button", { name: "Pick files" }).click();
  const dialog = page.getByRole("dialog", { name: "Select files" });
  await expect(dialog.getByRole("alert")).toHaveText("Couldn't load files.");
  await dialog.getByRole("combobox").fill("고객");
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect(dialog.getByRole("combobox")).toHaveValue("고객");
  await expect(dialog.getByRole("combobox")).toBeFocused();
  await dialog.getByRole("option", { name: /고객 현황\.md/ }).click();
  await page.screenshot({ path: info.outputPath("select-files.png") });
  await dialog.getByRole("button", { name: "Select" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(main.locator("#picked")).toHaveText(
    "고객 현황.md text/markdown # Customers",
  );
  const uri = "ws-file://PRA/docs/" + encodeURIComponent("고객 현황.md");
  expect(
    calls.find((call) => call.name === pluginCommands.selectFile.name)?.input,
  ).toMatchObject({ uri, fileSource: "remote" });

  await main.getByRole("button", { name: "Pick files" }).click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(main.locator("#picked")).toHaveText("none");

  await main.getByRole("button", { name: "Upload" }).click();
  await expect(main.locator("#uploaded")).toHaveText("attachment hello");
  const read = calls.findLast(
    (call) => call.name === pluginCommands.readResource.name,
  );
  expect(String(read?.input.uri)).toMatch(/^attachment:\/\/[\da-f-]{36}$/);
  const uploaded = await invoke(page.request, conversationCommands.attachment, {
    id: String(read?.input.uri).slice("attachment://".length),
  });
  expect(uploaded).toMatchObject({ name: "note.txt", size: 5, ready: true });
  await page.screenshot({ path: info.outputPath("files.png") });
  await owner.close();
  await member.close();
});

projectTest(
  "an answer widget selects a custom bundle, downloads its ZIP and uploads an attachment",
  async (
    {
      page: signedIn,
      browser,
      project: actual,
      workspaceDataDir,
      workspaceURL,
    },
    info,
  ) => {
    const page = await browser.newPage({
      baseURL: workspaceURL,
      storageState: await signedIn.context().storageState(),
    });
    await wireBoard(page, files);
    const resultId = randomUUID();
    const uri = "ui://board/main";
    await page.route("**/api/commands/plugin.openWidget", (route) =>
      route.fulfill({
        json: {
          id: resultId,
          pluginId,
          releaseId,
          input: {},
          result: { content: [] },
          resource: { uri, mimeType: "text/html+skybridge", text: files },
          csp,
        },
      }),
    );
    // Match the canonical project root returned by the desktop folder picker.
    const root = join(await realpath(workspaceDataDir), "bundle-project");
    await mkdir(join(root, "sales.board", "nested"), { recursive: true });
    execFileSync("git", ["init", "--quiet"], { cwd: root });
    await writeFile(
      join(root, "sales.board", "nested", "data.txt"),
      "Sales data",
    );
    const origin = "http://127.0.0.1:41739";
    await page.addInitScript((baseUrl) => {
      if (window === window.top)
        Object.defineProperty(window, "workSystemLocal", {
          value: {
            discovery: async () => ({ baseUrl, token: "fixture" }),
            chooseFolder: async () => null,
          },
        });
    }, origin);
    await page.route(origin + "/api/commands/**", async (route) => {
      const name = new URL(route.request().url()).pathname.split("/").at(-1);
      if (name === "local.files.readBundle") {
        const input = route.request().postDataJSON();
        expect(input.projectId).toBe(actual.id);
        expect(input.path).toBe("sales.board");
        return route.fulfill({ json: await readFileBundle(root, input.path) });
      }
      if (name === "local.plugin.listDev")
        return route.fulfill({ json: { plugins: [] } });
      return route.fulfill({
        status: 404,
        json: {
          error: { code: "not_connected", message: "Fixture unavailable." },
        },
      });
    });
    await page.route("**/api/commands/projects.files.listTree", (route) =>
      route.fulfill({
        json: { paths: ["sales.board/nested/data.txt"], revision: "r" },
      }),
    );
    await page.route("**/api/commands/projects.files.customTypes", (route) =>
      route.fulfill({
        json: {
          types: [
            {
              pluginId,
              pluginName: "board",
              releaseId,
              extension: "board",
              kind: "folder",
              name: "Board",
              required: ["nested/data.txt"],
              isDefault: true,
            },
          ],
        },
      }),
    );
    await invoke(page.request, conversationCommands.createThread, {
      channelId: actual.channelId,
      body: `{% ws_widget plugin="board" result="${resultId}" resource="${uri}" /%}`,
    });
    await page.goto("/#/channel/" + actual.channelId);
    const frame = page
      .frameLocator('iframe[title="Board"]')
      .frameLocator('iframe[title="Plugin content"]');
    await frame.getByRole("button", { name: "Pick files" }).click();
    const dialog = page.getByRole("dialog", { name: "Select files" });
    await dialog.getByRole("combobox").fill("sales.board");
    await expect(dialog.getByRole("option")).toHaveCount(1);
    await expect(dialog.getByText("data.txt")).toHaveCount(0);
    await dialog.getByRole("option").click();
    await dialog.getByRole("button", { name: "Select", exact: true }).click();
    await expect(frame.locator("#picked")).toContainText(
      "sales.board application/zip PK",
    );
    await expect(frame.locator("#picked")).toContainText("nested/data.txt");
    await expect(frame.locator("#picked")).toContainText("Sales data");
    await frame.getByRole("button", { name: "Upload" }).click();
    await expect(frame.locator("#uploaded")).toHaveText("attachment hello");
    await page.screenshot({ path: info.outputPath("answer-widget-files.png") });
  },
);

test("installs a Skybridge package ZIP and opens its Global tool and Drawer", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const root = join(workspaceDataDir, "skybridge-package");
    await mkdir(join(root, ".codex-plugin"), { recursive: true });
    await writeFile(
      join(root, ".codex-plugin/plugin.json"),
      JSON.stringify({
        name: "skybridge-board",
        version: "1.0.0",
        interface: { displayName: "Skybridge Board" },
      }),
    );
    await writeFile(
      join(root, "mcp.json"),
      JSON.stringify({
        mcpServers: { board: { command: "node", args: ["server.mjs"] } },
      }),
    );
    const tools = [
      {
        name: "show_board",
        _meta: {
          "openai/outputTemplate": "ui://board/main",
          "openai/ui": { entrypoints: [{ type: "global" }] },
        },
      },
      { name: "search", _meta: { "openai/widgetAccessible": true } },
      {
        name: "detail",
        _meta: {
          "openai/outputTemplate": "ui://board/detail",
          "openai/widgetAccessible": true,
        },
      },
    ].map((t) => ({
      ...t,
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: true,
      },
    }));
    await writeFile(
      join(root, "server.mjs"),
      `import {createInterface} from "node:readline";
      const pages=${JSON.stringify({ "ui://board/main": board, "ui://board/detail": detail })};
      for await (const line of createInterface({input:process.stdin})){
        const {id,method,params}=JSON.parse(line); if(id===undefined) continue;
        let result={};
        if(method==="initialize")result={protocolVersion:params.protocolVersion,capabilities:{tools:{},resources:{}},serverInfo:{name:"board",version:"1"}};
        if(method==="tools/list")result={tools:${JSON.stringify(tools)}};
        if(method==="resources/list")result={resources:Object.keys(pages).map(uri=>({uri,name:uri,mimeType:"text/html+skybridge"}))};
        if(method==="tools/call")result={content:[],structuredContent:params.name==="search"?{found:true}:{rows:3},_meta:{cursor:"c1"}};
        if(method==="resources/read")result={contents:[{uri:params.uri,mimeType:"text/html+skybridge",text:pages[params.uri]}]};
        console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
      }`,
    );
    const buffer = execFileSync(
      "zip",
      ["-q", "-", ".codex-plugin/plugin.json", "mcp.json", "server.mjs"],
      { cwd: root },
    );
    const page = await owner.newPage();
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "Apps" })
      .getByRole("button", { name: "Custom Apps", exact: true })
      .click();
    await mockPluginDirectory(page);
    await page
      .getByRole("button", { name: "Add to Apps", exact: true })
      .click();
    await page
      .getByRole("menuitem", { name: "Add plugin…", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("tab", { name: "Package" }).click();
    const choosing = page.waitForEvent("filechooser");
    await dialog.getByRole("button", { name: "Choose file" }).click();
    await (await choosing).setFiles({
      name: "skybridge.zip",
      mimeType: "application/zip",
      buffer,
    });
    await dialog.getByRole("button", { name: "Continue", exact: true }).click();
    await dialog.getByRole("radio", { name: "Workspace server" }).click();
    const adding = page.waitForResponse((r) =>
      r.url().endsWith("/api/commands/plugin.add"),
    );
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    const response = await adding;
    expect(response.ok(), await response.text()).toBe(true);
    const installation = pluginCommands.add.output.parse(await response.json());
    expect(installation.fileTypes).toEqual([]);
    await page.goto("/apps/skybridge-board");
    const frame = page
      .locator("[data-frame]")
      .first()
      .frameLocator("iframe")
      .frameLocator('iframe[title="Plugin content"]');
    await expect(frame.locator("#values")).toContainText("rows:3 cursor:c1");
    await frame.getByRole("button", { name: "Call tool" }).click();
    await expect(frame.locator("#tool")).toHaveText("tool:true");
    await frame.getByRole("button", { name: "Save state" }).click();
    await frame.getByRole("button", { name: "Open modal" }).click();
    const modal = page
      .locator('[data-slot="drawer-tab"]')
      .frameLocator("iframe")
      .frameLocator('iframe[title="Plugin content"]');
    await expect(modal.locator("output")).toHaveText("detail:7");
    await page.screenshot({ path: info.outputPath("installed-skybridge.png") });
    await page
      .locator('[data-slot="drawer-tab"]')
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await expect(frame.locator("#saved")).toHaveText("state:1");
  } finally {
    await owner.close();
    await member.close();
  }
});
