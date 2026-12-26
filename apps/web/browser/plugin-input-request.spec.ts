import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { expect, type Locator, type Page } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { pluginCommands } from "@work-system/protocol/plugins";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { listen } from "../../local/src/http.ts";
import { Runtime } from "../../local/src/runtime.ts";
import { layoutKey } from "../src/features/account/shell-storage";
import { pluginLocation } from "../src/features/plugins/location";
import { chooseOpenPlacement } from "./open-placement-menu";
import { mockPluginDirectory } from "./plugin-install";

const widths = [1424, 710, 480] as const;
const evidence = process.env.PLUGIN_INPUT_EVIDENCE_DIR;
const question = "Which part should go on the order?";

// A plugin made with the MCP SDK whose tool asks the member which part to order (07 PB-09).
const server =
  String.raw`import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
const server = new McpServer({ name: "parts", version: "1.0.0" });
const uri = "ui://parts/home.html";
const html = '<!doctype html><main><h1>Parts library</h1><button id="pick" type="button">Pick a part</button><p id="answer">No part yet</p></main><script>document.getElementById("pick").addEventListener("click",async()=>{const result=await window.openai.callTool("pick_part",{});document.getElementById("answer").textContent=JSON.stringify(result.structuredContent);});</script>';
server.registerResource("home", uri, { mimeType: "text/html;profile=mcp-app" }, async () => ({
  contents: [{ uri, mimeType: "text/html;profile=mcp-app", text: html }],
}));
server.registerTool("home", {
  description: "Opens the parts library.",
  annotations: { readOnlyHint: true },
  _meta: { ui: { resourceUri: uri, visibility: ["app", "model"] }, "openai/ui": { entrypoints: [{ type: "global" }] } },
}, async () => ({ content: [] }));
server.registerTool("pick_part", {
  description: "Asks the member which part goes on the order.",
  annotations: { readOnlyHint: true },
}, async () => {
  const answer = await server.server.elicitInput({
    mode: "form",
    message: "__QUESTION__",
    requestedSchema: {
      type: "object",
      properties: {
        part: { type: "string", title: "Part", oneOf: [
          { const: "bracket", title: "Bracket" },
          { const: "hinge", title: "Hinge" },
        ] },
        quantity: { type: "integer", title: "Quantity", minimum: 1 },
        note: { type: "string", title: "Note", description: "Shown on the order" },
        rush: { type: "boolean", title: "Rush order" },
      },
      required: ["part", "quantity"],
    },
  });
  return { content: [{ type: "text", text: JSON.stringify(answer) }], structuredContent: answer };
});
await server.connect(new StdioServerTransport());
`.replace("__QUESTION__", question);

async function partsPackage(directory: string) {
  await mkdir(directory, { recursive: true });
  // The package carries the SDK in one file, as a plugin's build would.
  const esbuild = createRequire(createRequire(import.meta.url).resolve("vite"))(
    "esbuild",
  ) as typeof import("esbuild");
  await esbuild.build({
    stdin: {
      contents: server,
      resolveDir: fileURLToPath(new URL("..", import.meta.url)),
      sourcefile: "server.mjs",
    },
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: join(directory, "server.mjs"),
    logLevel: "error",
  });
  await writeFile(
    join(directory, "plugin.json"),
    JSON.stringify({
      name: "parts",
      version: "1.0.0",
      description: "Parts for orders",
      interface: { displayName: "Parts" },
      extensions: { "work-system": { runOn: "server" } },
      mcpServers: { parts: { command: "node", args: ["server.mjs"] } },
    }),
  );
  return execFileSync("zip", ["-q", "-", "plugin.json", "server.mjs"], {
    cwd: directory,
  });
}

async function shot(page: Page, name: string) {
  if (!evidence) return;
  await mkdir(evidence, { recursive: true });
  await page.screenshot({
    path: join(evidence, name + ".png"),
    animations: "disabled",
  });
}

async function eachWidth(page: Page, name: string, visible: Locator) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 920 });
    await expect(visible).toBeVisible();
    await shot(page, name + "-" + width);
  }
  await page.setViewportSize({ width: 1424, height: 920 });
}

/** The Codex fixture connects here and sends the run's MCP requests the test writes. */
async function harnessSocket(path: string) {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(path, resolve));
  const connected = new Promise<Socket>((resolve) =>
    server.once("connection", resolve),
  );
  const waiters = new Map<string, (packet: { body: unknown }) => void>();
  connected.then((socket) =>
    createInterface({ input: socket }).on("line", (line) => {
      const packet = JSON.parse(line);
      waiters.get(packet.serial)?.(packet);
      waiters.delete(packet.serial);
    }),
  );
  return {
    close: () => server.close(),
    async rpc(id: number, method: string, params: Record<string, unknown>) {
      const socket = await connected;
      const serial = randomUUID();
      const packet = await new Promise<{ body: unknown }>((resolve) => {
        waiters.set(serial, resolve);
        socket.write(
          JSON.stringify({
            serial,
            message: { jsonrpc: "2.0", id, method, params },
          }) + "\n",
        );
      });
      return packet.body as { result?: Record<string, unknown> };
    },
  };
}

async function fillPart(scope: Locator, page: Page) {
  const part = scope.getByRole("combobox").first();
  await part.click();
  await page.getByRole("option", { name: "Hinge", exact: true }).click();
  await scope.getByRole("textbox", { name: /Quantity/ }).fill("3");
}

test("07 PB-09: an SDK plugin's tool asks for input over its view and in the Agent's reply", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}) => {
  test.setTimeout(240_000);
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
    viewport: { width: 1424, height: 920 },
  });
  const member = await browser.newContext({ baseURL: workspaceURL });
  const socketPath = join(workspaceDataDir, "h.sock");
  const harness = await harnessSocket(socketPath);
  const env: Record<string, string> = {
    WORK_SYSTEM_LOCAL_DATA_DIR: join(workspaceDataDir, "device"),
    WORK_SYSTEM_CODEX_PATH: fileURLToPath(
      new URL("../../local/test/fixtures/codex.mjs", import.meta.url),
    ),
    WS_FIXTURE_PLAN: "default",
    WS_FIXTURE_SETTINGS: "1",
    WS_FIXTURE_ISSUE_SOCKET: socketPath,
  };
  const previous = Object.fromEntries(
    Object.keys(env).map((name) => [name, process.env[name]]),
  );
  Object.assign(process.env, env);
  const runtime = new Runtime();
  let endpoint: Awaited<ReturnType<typeof listen>> | undefined;
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const page = await owner.newPage();
    const session = await invoke(page.request, accountCommands.getSession, {});

    // Install the package on the workspace server through Add plugin.
    await mockPluginDirectory(page);
    await page.goto("/");
    await page
      .getByRole("button", { name: "Custom Apps", exact: true })
      .click();
    await page.getByRole("button", { name: "Add plugin", exact: true }).click();
    const add = page.getByRole("dialog");
    await add.getByRole("tab", { name: "Package", exact: true }).click();
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      add.getByRole("button", { name: "Choose file" }).click(),
    ]);
    await chooser.setFiles({
      name: "parts.zip",
      mimeType: "application/zip",
      buffer: await partsPackage(join(workspaceDataDir, "parts")),
    });
    await add.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(add.getByRole("heading", { name: "Add Parts" })).toBeVisible();
    await expect(
      add.getByRole("radio", { name: "Workspace server", exact: true }),
    ).toBeChecked();
    await add.getByRole("button", { name: "Add", exact: true }).click();
    await expect(add).toBeHidden();

    // A tool the view calls asks over the view, in a floating tab and in a Drawer.
    const row = page
      .locator('[data-slot="custom-apps-item"]')
      .getByRole("button", { name: "Parts", exact: true });
    const answers: unknown[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/api/commands/plugin.answerInput"))
        answers.push(request.postDataJSON());
    });
    for (const [place, menu, frame] of [
      ["floating", "Floating tab", '[data-slot="floating-tab-dialog"]'],
      ["drawer", "Drawer", '[data-slot="drawer-tab"]'],
    ] as const) {
      if (place === "floating") {
        await row.click({ button: "right" });
        await chooseOpenPlacement(page, menu);
      } else {
        const installed = await invoke(owner.request, pluginCommands.list, {});
        const parts = installed.plugins.find(
          (plugin) => plugin.name === "parts",
        );
        if (!parts) throw new Error("Installed Parts package is missing");
        const entry = {
          ...pluginLocation(
            { pluginId: parts.id, entrypoint: "global" },
            "Parts",
          ),
          scroll: 0,
        };
        await page.addInitScript(
          ({ key, entry }) => {
            if (window.top !== window || sessionStorage.getItem("parts-layout"))
              return;
            sessionStorage.setItem("parts-layout", "1");
            const layout = JSON.parse(localStorage.getItem(key) ?? "{}");
            const pane = layout.tabs.find(
              (tab: { id: string }) => tab.id === layout.active,
            ).selected;
            layout.frames.partsDrawer = {
              id: "partsDrawer",
              entries: [entry],
              index: 0,
            };
            layout.drawers[pane] = "partsDrawer";
            localStorage.setItem(key, JSON.stringify(layout));
          },
          { key: layoutKey(session.workspace.id, session.member.id), entry },
        );
        await page.goto("/");
      }
      const tab = page.locator(frame);
      await expect(tab).toBeVisible();
      const guest = tab
        .frameLocator('iframe[title="Parts"]')
        .frameLocator('iframe[title="Plugin content"]');
      await guest.getByRole("button", { name: "Pick a part" }).click();
      const dialog = page.getByRole("dialog", { name: question });
      await eachWidth(page, "view-" + place, dialog);
      if (place === "floating") {
        // Continue with the required fields empty shows why under each.
        await dialog
          .getByRole("button", { name: "Continue", exact: true })
          .click();
        await expect(dialog.getByText("This field is required.")).toHaveCount(
          2,
        );
        await shot(page, "view-floating-required-1424");
        await fillPart(dialog, page);
        await expect(dialog.getByText("This field is required.")).toHaveCount(
          0,
        );
        // The server's refusal of a value shows under its field. The page
        // sends a number for the note once, so the server refuses it.
        await page.route(
          "**/api/commands/plugin.answerInput",
          (route) => {
            const body = route.request().postDataJSON();
            return route.continue({
              postData: JSON.stringify({
                ...body,
                content: { ...body.content, note: 5 },
              }),
            });
          },
          { times: 1 },
        );
        await dialog.getByRole("textbox", { name: /Note/ }).fill("Desk");
        await dialog
          .getByRole("button", { name: "Continue", exact: true })
          .click();
        await expect(
          dialog.getByText("Enter text.", { exact: true }),
        ).toBeVisible();
        await shot(page, "view-floating-server-refusal-1424");
        await dialog
          .getByRole("textbox", { name: /Note/ })
          .fill("Leave at the desk");
        await expect(
          dialog.getByText("Enter text.", { exact: true }),
        ).toHaveCount(0);
        await shot(page, "view-floating-filled-1424");
        await dialog
          .getByRole("button", { name: "Continue", exact: true })
          .click();
        await expect(dialog).toBeHidden();
        await expect(
          guest.getByText(
            JSON.stringify({
              action: "accept",
              content: {
                part: "hinge",
                quantity: 3,
                note: "Leave at the desk",
                rush: false,
              },
            }),
          ),
        ).toBeVisible();
        await shot(page, "view-floating-answered-1424");
        // Escape cancels.
        await guest.getByRole("button", { name: "Pick a part" }).click();
        await expect(dialog).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(guest.getByText('{"action":"cancel"}')).toBeVisible();
        await tab.getByRole("button", { name: "Close", exact: true }).click();
      } else {
        await dialog
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await expect(guest.getByText('{"action":"decline"}')).toBeVisible();
        await shot(page, "view-drawer-declined-1424");
        await tab.getByRole("button", { name: "Close", exact: true }).click();
      }
    }
    expect(
      answers.map((answer) => (answer as { action: string }).action),
    ).toEqual(["accept", "accept", "cancel", "decline"]);

    // An Agent's call to the same tool asks in its reply.
    await runtime.parent({
      type: "bind",
      accountId: session.member.id,
      workspaceId: session.workspace.id,
      serverOrigin: workspaceURL,
      sessionCookie: (await owner.cookies())
        .map(({ name, value }) => name + "=" + value)
        .join("; "),
    });
    const connectionId = runtime.agents?.connection("codex");
    if (!connectionId) throw new Error("The device did not bind");
    const registration = {
      expectedMemberId: session.member.id,
      expectedWorkspaceId: session.workspace.id,
    };
    const choice = { connectionId, model: "fixture-model", effort: "" };
    await runtime.command("local.agent.registrations.add", {
      ...registration,
      agent: {
        ...choice,
        harness: "codex",
        alias: "Fixture",
        prefix: "Codex",
        efforts: [],
      },
    });
    await runtime.command("local.agent.registrations.select", {
      ...registration,
      ...choice,
    });
    const starts: { threadId: string }[] = [];
    endpoint = await listen(workspaceURL, async (name, input) => {
      const result = await runtime.command(name, input);
      if (name === "local.agent.start")
        starts.push(result as { threadId: string });
      return result;
    });
    await page.addInitScript((discovery) => {
      Object.assign(window, {
        workSystemLocal: { discovery: async () => discovery },
      });
    }, endpoint.discovery);
    await page.addInitScript(
      (key) => {
        if (window.top !== window) return;
        const next = sessionStorage.getItem("next-layout");
        if (!next) return;
        sessionStorage.removeItem("next-layout");
        localStorage.setItem(key, next);
      },
      layoutKey(session.workspace.id, session.member.id),
    );
    await page.goto("/");
    await page
      .locator('[data-slot="app-list"]')
      .getByRole("button", { name: "Home", exact: true })
      .click();
    await page
      .getByRole("navigation", { name: "Home", exact: true })
      .getByRole("button", { name: "general", exact: true })
      .click();
    const composer = page.locator('[data-slot="composer"]').first();
    const input = composer.locator(
      '[data-slot="composer-input"] [contenteditable="true"]',
    );
    await input.click();
    await composer.getByRole("tab", { name: "Write with AI" }).click();
    await input.fill("Order a part.");
    await composer.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => starts.length).toBe(1);
    const tools = await harness.rpc(1, "tools/list", {});
    const listed = (tools.result?.tools ?? []) as { name: string }[];
    expect(listed.map((tool) => tool.name)).toContain("plugin_parts_pick_part");
    const called = harness.rpc(2, "tools/call", {
      name: "plugin_parts_pick_part",
      arguments: {},
    });

    const entry = {
      kind: "thread",
      id: starts[0]?.threadId,
      title: "Agent run",
      scroll: 0,
    };
    const frame = (id: string) => ({ id, entries: [entry], index: 0 });
    await page.evaluate(
      (value) => sessionStorage.setItem("next-layout", value),
      JSON.stringify({
        frames: {
          left: frame("left"),
          drawer: frame("drawer"),
          float: frame("float"),
        },
        tabs: [{ id: "main", panes: ["left"], selected: "left", ratio: 0.5 }],
        active: "main",
        focus: "left",
        floating: ["float"],
        dialog: null,
        drawers: { left: "drawer" },
        visits: [],
        closed: [],
        collapsed: true,
        app: "home",
      }),
    );
    await page.goto("/");
    const drawer = page.locator('[data-slot="drawer-tab"]');
    const drawerCard = drawer.getByText(question).first();
    await eachWidth(page, "agent-drawer", drawerCard);
    await drawer.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "Agent run", exact: true }).click();
    const floating = page.locator('[data-slot="floating-tab-dialog"]');
    await eachWidth(
      page,
      "agent-floating",
      floating.getByText(question).first(),
    );
    const form = floating;
    await form.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(
      form.getByText("This field is required.").first(),
    ).toBeVisible();
    await shot(page, "agent-floating-required-1424");
    await fillPart(form, page);
    await shot(page, "agent-floating-filled-1424");
    await form.getByRole("button", { name: "Continue", exact: true }).click();
    const result = await called;
    expect(result.result?.structuredContent).toEqual({
      action: "accept",
      content: { part: "hinge", quantity: 3 },
    });
    await expect(floating.getByText(/Answered/).first()).toBeVisible();
    await shot(page, "agent-floating-answered-1424");
  } finally {
    harness.close();
    await owner.close();
    await member.close();
    if (endpoint) {
      endpoint.server.closeAllConnections();
      await new Promise<void>((resolve) =>
        endpoint?.server.close(() => resolve()),
      );
    }
    await runtime.shutdown();
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
