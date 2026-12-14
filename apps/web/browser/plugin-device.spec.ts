import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands } from "@work-system/protocol/conversations";
import { pluginCommands } from "@work-system/protocol/plugins";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { listen } from "../../local/src/http";
import { Runtime } from "../../local/src/runtime";
import {
  captureWidths,
  clickClock,
  expectVisibleAt,
  failRead,
  gate,
} from "./loading-feedback";

async function makeZip(dir: string, version: number) {
  await mkdir(dir, { recursive: true });
  const html = `<!doctype html><main>Device panel</main><script>
    function send(message) { parent.postMessage({ jsonrpc: "2.0", ...message }, "*"); }
    addEventListener("message", ({source, data}) => {
      if (source !== parent) return;
      if (data?.id === 1 && data.result) send({method:"ui/notifications/initialized"});
    });
    send({id:1,method:"ui/initialize",params:{protocolVersion:"2026-01-26",appInfo:{name:"Finder",version:"1"},appCapabilities:{}}});
    </script>`;
  await writeFile(
    join(dir, "Finder Tags.mjs"),
    `import {createInterface} from "node:readline";
    const ui = "ui://finder/panel";
    for await(const line of createInterface({input:process.stdin})){
      const {id,method,params} = JSON.parse(line);
      if(id === undefined) continue;
      let result = {};
      if (method === "initialize") result = {protocolVersion:params.protocolVersion,serverInfo:{name:"finder",version:"1"},capabilities:{tools:{},resources:{}}};
      if (method === "tools/list") result = {tools:[{name:"panel",inputSchema:{type:"object"},_meta:{ui:{visibility:["app"],resourceUri:ui},"openai/ui":{entrypoints:[{type:"global"}]}}}]};
      if (method === "tools/call") result = {content:[]};
      if (method === "resources/read") result = {contents:[{uri:ui,mimeType:"text/html;profile=mcp-app",text:${JSON.stringify(html)}}]};
      console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
    }`,
  );
  await writeFile(
    join(dir, "plugin.json"),
    JSON.stringify({
      name: "finder-tags",
      version: String(version) + ".0.0",
      interface: { displayName: "Finder Tags" },
      extensions: { "work-system": { runOn: "device" } },
    }),
  );
  await writeFile(
    join(dir, "mcp.json"),
    JSON.stringify({
      mcpServers: {
        tags: {
          command: "node",
          args: ["Finder Tags.mjs", "--version", String(version)],
          env: { PERSONAL: "" },
        },
      },
    }),
  );
  return execFileSync(
    "zip",
    ["-q", "-", "plugin.json", "mcp.json", "Finder Tags.mjs"],
    { cwd: dir },
  );
}

test("installed plugin settings retain the removal dialog through progress, failure and retry", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
    colorScheme: "light",
  });
  const member = await browser.newContext({ baseURL: workspaceURL });
  const fail = gate();
  const allow = gate();
  let attempts = 0;
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const zip = await makeZip(join(workspaceDataDir, "remove-plugin"), 1);
    const uploadId = randomUUID();
    const upload = await invoke(owner.request, conversationCommands.upload, {
      id: uploadId,
      name: "finder.zip",
      size: zip.length,
      offset: 0,
      data: zip.toString("base64"),
    });
    expect(upload.ready).toBe(true);
    const source = { source: "package", uploadId };
    const inspected = await invoke(
      owner.request,
      pluginCommands.inspect,
      source,
    );
    const plugin = await invoke(owner.request, pluginCommands.add, {
      ...source,
      packageHash: inspected.packageHash,
    });
    const page = await owner.newPage();
    await page.route(
      `**/api/commands/${pluginCommands.remove.name}`,
      async (route) => {
        expect(route.request().postDataJSON()).toEqual({ pluginId: plugin.id });
        if (++attempts === 1) {
          await fail.wait;
          await route.fulfill(failRead);
          return;
        }
        await allow.wait;
        await route.continue();
      },
    );
    await page.goto(
      `/#/plugin-details/${encodeURIComponent(JSON.stringify(["installed", plugin.id]))}`,
    );
    await page.getByRole("tab", { name: "Settings", exact: true }).click();
    await page
      .getByRole("button", { name: "Remove plugin", exact: true })
      .click();
    const dialog = page.getByRole("alertdialog");
    const remove = dialog.getByRole("button", { name: "Remove", exact: true });
    const progress = dialog.getByRole("button", { name: "Removing…" });
    await clickClock(remove);
    const first = await expectVisibleAt(progress);
    await expect(progress).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
    fail.release();
    const failed = await expectVisibleAt(
      dialog.getByText("Couldn't remove this plugin."),
    );
    const authority = async () =>
      (await invoke(owner.request, pluginCommands.list, {})).plugins.some(
        (item) => item.id === plugin.id,
      );
    expect(await authority()).toBe(true);
    await clickClock(remove);
    const retryFirst = await expectVisibleAt(progress);
    await captureWidths(page, info, "plugin-removing");
    allow.release();
    await expect(dialog).toHaveCount(0);
    const complete = await expectVisibleAt(
      page.getByText("This page doesn't exist or you don't have access."),
    );
    expect(await authority()).toBe(false);
    expect(attempts).toBe(2);
    console.log(
      JSON.stringify({
        flow: "remove-plugin",
        first,
        failed,
        retryFirst,
        complete,
      }),
    );
  } finally {
    fail.release();
    allow.release();
    await owner.close();
    await member.close();
  }
});

test("a member reviews each changed device command before its installed view opens", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({ baseURL: workspaceURL });
  const previous = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(
    workspaceDataDir,
    "member-sidecar",
  );
  const runtime = new Runtime();
  let sidecar: Awaited<ReturnType<typeof listen>> | undefined;
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const me = await invoke(member.request, accountCommands.getSession, {});
    const cookies = (await member.cookies(workspaceURL))
      .map((c) => c.name + "=" + c.value)
      .join("; ");
    await runtime.parent({
      type: "bind",
      accountId: me.member.id,
      workspaceId: me.workspace.id,
      serverOrigin: workspaceURL,
      sessionCookie: cookies,
    });
    const opened: unknown[] = [];
    sidecar = await listen(workspaceURL, (name, input) => {
      if (name === "local.plugin.open") opened.push(input);
      return runtime.command(name, input);
    });
    const upload = async (version: number) => {
      const bytes = await makeZip(join(workspaceDataDir, "package"), version);
      const id = randomUUID();
      const uploaded = await invoke(
        owner.request,
        conversationCommands.upload,
        {
          id,
          name: "finder.zip",
          size: bytes.length,
          offset: 0,
          data: bytes.toString("base64"),
        },
      );
      expect(uploaded.ready).toBe(true);
      return id;
    };
    const source = { source: "package", uploadId: await upload(1) };
    const inspect = await invoke(owner.request, pluginCommands.inspect, source);
    expect(inspect.runOn).toBe("device");
    const plugin = await invoke(owner.request, pluginCommands.add, {
      ...source,
      packageHash: inspect.packageHash,
    });
    const place =
      "/#/plugin/" +
      encodeURIComponent(
        JSON.stringify({
          source: "installed",
          pluginId: plugin.id,
          entrypoint: "global",
        }),
      );
    const page = await member.newPage();
    await page.addInitScript((discovery) => {
      if (window === window.top)
        Object.defineProperty(window, "workSystemLocal", {
          value: {
            discovery: async () => discovery,
            chooseFolder: async () => null,
          },
        });
    }, sidecar.discovery);
    await page.goto(place);
    const allow = page.getByRole("button", { name: "Allow", exact: true });
    await expect(allow).toBeVisible();
    await expect(
      page.getByText('node "Finder Tags.mjs" --version 1', { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("finder.zip", { exact: false })).toBeVisible();
    await expect(page.getByText(/It was added by Owner\./)).toBeVisible();
    expect(opened).toHaveLength(0);
    await page.screenshot({ path: info.outputPath("device-before-allow.png") });
    await allow.click();
    await page.getByRole("button", { name: "Set up", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("PERSONAL", { exact: true }).fill("isolated-value");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    const guest = page
      .frameLocator('iframe[title="Finder Tags"]')
      .frameLocator('iframe[title="Plugin content"]');
    await expect(
      guest.getByText("Device panel", { exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect(
      guest.getByText("Device panel", { exact: true }),
    ).toBeVisible();
    await expect(allow).toHaveCount(0);
    const staged = await invoke(owner.request, pluginCommands.updates, {
      pluginId: plugin.id,
      uploadId: await upload(2),
    });
    await invoke(owner.request, pluginCommands.activate, {
      pluginId: plugin.id,
      releaseId: staged.releaseId,
    });
    await page.reload();
    await expect(allow).toBeVisible();
    await expect(
      page.getByText('node "Finder Tags.mjs" --version 2', { exact: true }),
    ).toBeVisible();
    expect(opened).not.toContainEqual(
      expect.objectContaining({ releaseId: staged.releaseId }),
    );
    await allow.click();
    await expect(
      guest.getByText("Device panel", { exact: true }),
    ).toBeVisible();
    expect(opened).toContainEqual(
      expect.objectContaining({
        pluginId: plugin.id,
        releaseId: staged.releaseId,
      }),
    );
  } finally {
    await Promise.all([owner.close(), member.close()]);
    if (sidecar) {
      sidecar.server.closeAllConnections();
      await new Promise<void>((resolve) =>
        sidecar?.server.close(() => resolve()),
      );
    }
    runtime.close();
    if (previous === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = previous;
  }
});
