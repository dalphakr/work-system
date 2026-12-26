import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { pluginCommands as c } from "@work-system/protocol/plugins";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { listen } from "../../local/src/http";
import { Runtime } from "../../local/src/runtime";
import { mockPluginDirectory } from "./plugin-install";

async function archive(directory: string, version: string) {
  const manifest = {
    name: "archive-notes",
    version,
    interface: { displayName: "Archive notes" },
    extensions: {
      "work-system": { screens: [{ type: "global", resource: "index.html" }] },
    },
  };
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "plugin.json"), JSON.stringify(manifest));
  await writeFile(join(directory, "index.html"), "<main>Archive notes</main>");
  return execFileSync("zip", ["-q", "-", "plugin.json", "index.html"], {
    cwd: directory,
  });
}

async function choose(page: Page, button: Locator, buffer: Buffer) {
  const [dialog] = await Promise.all([
    page.waitForEvent("filechooser"),
    button.click(),
  ]);
  await dialog.setFiles({
    name: "release.zip",
    mimeType: "application/zip",
    buffer,
  });
}

test("package releases can be inspected, added and updated after a rejected ZIP", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const dir = join(workspaceDataDir, "package-fixture");
    const first = await archive(dir, "1.0.0");
    const second = await archive(dir, "2.0.0");
    const page = await owner.newPage();
    await page.route("**/api/commands/plugin.browse", (route) =>
      route.abort("internetdisconnected"),
    );
    await page.goto("/");
    await page
      .getByRole("button", { name: "Custom Apps", exact: true })
      .click();
    await page.getByRole("button", { name: "Add plugin", exact: true }).click();
    const dialog = page.getByRole("dialog");
    const packageTab = dialog.getByRole("tab", {
      name: "Package",
      exact: true,
    });
    await expect(dialog.getByRole("alert")).toContainText(
      "Can't reach the server.",
    );
    await expect(
      dialog.getByRole("button", { name: "Try again" }),
    ).toBeVisible();
    await expect(dialog.getByRole("button", { name: /^Install / })).toHaveCount(
      0,
    );
    await packageTab.click();
    const next = dialog.getByRole("button", { name: "Continue", exact: true });
    await expect(next).toBeDisabled();
    await choose(
      page,
      dialog.getByRole("button", { name: "Choose file" }),
      Buffer.from("incomplete archive"),
    );
    await next.click();
    await expect(dialog.getByText("This plugin can't be added")).toBeVisible();
    await choose(
      page,
      dialog.getByRole("button", { name: /choose|replace/i }),
      first,
    );
    await next.click();
    const review = dialog.getByRole("heading", { name: "Add Archive notes" });
    await expect(review).toBeVisible();
    await expect(dialog.getByRole("tablist")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Back", exact: true }).click();
    await expect(packageTab).toHaveAttribute("aria-selected", "true");
    await expect(
      dialog.getByText("release.zip", { exact: true }),
    ).toBeVisible();
    await dialog.getByRole("tab", { name: "Browse plugins" }).click();
    await expect(dialog.getByRole("alert")).toContainText(
      "Can't reach the server.",
    );
    await packageTab.click();
    await expect(
      dialog.getByText("release.zip", { exact: true }),
    ).toBeVisible();
    await next.click();
    await expect(review).toBeVisible();
    await page.screenshot({ path: info.outputPath("package-review.png") });
    const added = page.waitForResponse((response) =>
      response.url().endsWith("/api/commands/plugin.add"),
    );
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    const response = await added;
    expect(response.ok()).toBe(true);
    const plugin = c.add.output.parse(await response.json());
    expect(response.request().postDataJSON().packageHash).toBe(
      createHash("sha256").update(first).digest("hex"),
    );
    await expect(dialog).toBeHidden();
    const row = page
      .locator('[data-slot="custom-apps-item"]')
      .getByRole("button", { name: "Archive notes", exact: true });
    await expect(row).toBeVisible();
    await expect(page.getByRole("button", { name: "Add plugin" })).toHaveCount(
      0,
    );
    await row.click({ button: "right" });
    await page
      .getByRole("menuitem", { name: "Plugin details", exact: true })
      .click();
    await page.getByRole("tab", { name: "Releases", exact: true }).click();
    const upload = page.getByRole("button", { name: "Upload new version" });
    await choose(page, upload, Buffer.from("broken replacement"));
    await expect(
      page.getByRole("button", { name: "Try again", exact: true }),
    ).toBeVisible();
    const details = () => invoke(owner.request, c.get, { pluginId: plugin.id });
    expect((await details()).latestReleaseId).toBe(plugin.activeReleaseId);
    await choose(page, upload, second);
    const update = page.getByRole("button", { name: "Update", exact: true });
    await expect(update).toBeVisible();
    const staged = await details();
    expect(staged.activeReleaseId).toBe(plugin.activeReleaseId);
    expect(staged.latestReleaseId).not.toBe(staged.activeReleaseId);
    await update.click();
    await expect(
      page.locator('[data-slot="plugin-details-head"]').getByText(/v2\.0\.0/),
    ).toBeVisible();
    expect((await details()).activeReleaseId).toBe(staged.latestReleaseId);
    await page.screenshot({ path: info.outputPath("package-releases.png") });
    const reader = await member.newPage();
    await reader.goto(
      "/#/plugin-details/" +
        encodeURIComponent(JSON.stringify(["installed", plugin.id])),
    );
    await expect(
      reader.locator('[data-slot="plugin-details-head"]').getByText(/v2\.0\.0/),
    ).toBeVisible();
    await reader.getByRole("tab", { name: "Releases", exact: true }).click();
    await expect(
      reader.getByRole("button", { name: "Upload new version" }),
    ).toHaveCount(0);
  } finally {
    await member.close();
    await owner.close();
  }
});

async function fileOnlyArchive(
  directory: string,
  kind: "static" | "server" | "menu" | "device",
) {
  const name = `notes-${kind}`;
  const fileTypes = [{ kind: "file", extension: "notes", name: "Note" }];
  await mkdir(directory, { recursive: true });
  const files: Record<string, string> = {
    "plugin.json": JSON.stringify({
      name,
      version: "1.0.0",
      interface: { displayName: name },
      extensions: {
        "work-system": {
          fileTypes,
          ...(kind === "static"
            ? {
                screens: [
                  {
                    type: "file",
                    extensions: ["notes"],
                    resource: "file.html",
                  },
                ],
              }
            : { runOn: kind === "device" ? "device" : "server" }),
          ...(kind === "menu"
            ? { menu: [{ title: "Notes", path: "/notes", icon: "columns-3" }] }
            : {}),
        },
      },
    }),
  };
  if (kind === "static") files["file.html"] = "<main>Note</main>";
  else {
    files["mcp.json"] = JSON.stringify({
      mcpServers: { notes: { command: "node", args: ["server.mjs"] } },
    });
    files["server.mjs"] = `import {createInterface} from "node:readline";
      const uri="ui://notes/file";
      for await (const line of createInterface({input:process.stdin})){
        const {id,method,params}=JSON.parse(line);
        if (id===undefined) continue;
        let result={};
        if(method==="initialize") result={protocolVersion:params.protocolVersion,capabilities:{tools:{},resources:{}},serverInfo:{name:"Notes",version:"1"}};
        if(method==="tools/list") result={tools:[{name:"note",inputSchema:{type:"object"},_meta:{ui:{resourceUri:uri,visibility:["app"]},"openai/ui":{entrypoints:[{type:"file",extensions:[".notes"]}]}}}]};
        if(method==="resources/list") result={resources:[{uri,name:"Note",mimeType:"text/html;profile=mcp-app"}]};
        if(method==="resources/read") result={contents:[{uri,mimeType:"text/html;profile=mcp-app",text:"<main>Note</main>"}]};
        if(method==="tools/call") result={content:[]};
        console.log(JSON.stringify({id,result,jsonrpc:"2.0"}));
      }`;
  }
  for (const [file, contents] of Object.entries(files))
    await writeFile(join(directory, file), contents);
  return execFileSync("zip", ["-q", "-", ...Object.keys(files)], {
    cwd: directory,
  });
}

test("File-only packages warn at the verified stage and preserve the failed menu review", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({ baseURL: workspaceURL });
  const previousDir = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(
    workspaceDataDir,
    "notes-device",
  );
  const runtime = new Runtime();
  let sidecar: Awaited<ReturnType<typeof listen>> | undefined;
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const page = await owner.newPage();
    await mockPluginDirectory(page);
    await page.goto("/");
    const warning =
      "This plugin has no home screen, so members can't browse all .notes files.";
    for (const kind of ["static", "server", "device", "menu"] as const) {
      const name = "notes-" + kind;
      await page
        .getByRole("navigation", { name: "Apps" })
        .getByRole("button", { name: "Custom Apps", exact: true })
        .click();
      await page
        .getByRole("button", { name: "Add to Apps", exact: true })
        .click();
      await page
        .getByRole("menuitem", { name: "Add plugin…", exact: true })
        .click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("tab", { name: "Package", exact: true }).click();
      await choose(
        page,
        dialog.getByRole("button", { name: "Choose file" }),
        await fileOnlyArchive(join(workspaceDataDir, name), kind),
      );
      const inspecting = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response.url().endsWith("/api/commands/plugin.inspect"),
      );
      await dialog
        .getByRole("button", { name: "Continue", exact: true })
        .click();
      const inspection = await inspecting;
      expect(inspection.ok(), await inspection.text()).toBe(true);
      await expect(
        dialog.getByRole("heading", { name: "Add " + name }),
      ).toBeVisible();
      const review = dialog.getByText(warning, { exact: true });
      if (kind === "static") await expect(review).toBeVisible();
      else await expect(review).toHaveCount(0);
      if (kind === "server" || kind === "menu")
        await expect(
          dialog.getByRole("radio", { name: "Workspace server", exact: true }),
        ).toBeChecked();
      if (kind === "static")
        await page.screenshot({ path: info.outputPath("static-review.png") });
      const adding = page.waitForResponse((r) =>
        r.url().endsWith("/api/commands/plugin.add"),
      );
      await dialog.getByRole("button", { name: "Add", exact: true }).click();
      const response = await adding;
      if (kind === "menu") {
        const reason = "menu: A Global entrypoint is required.";
        expect(await response.json()).toMatchObject({
          error: { code: "invalid_plugin", message: reason },
        });
        await expect(dialog.getByText(reason, { exact: true })).toBeVisible();
        await page.screenshot({ path: info.outputPath("invalid-menu.png") });
        break;
      }
      const added = c.add.output.parse(await response.json());
      expect(added.globalStatus).toBe(
        kind === "device" ? "unverified" : "absent",
      );
      const toast = page
        .locator('[data-slot="toast"]')
        .filter({ hasText: name + " added" });
      await expect(toast).toBeVisible();
      await expect(
        toast.getByRole("button", { name: "Open", exact: true }),
      ).toHaveCount(0);
      if (kind === "server") {
        await expect(toast.getByText(warning, { exact: true })).toBeVisible();
        await page.screenshot({ path: info.outputPath("server-added.png") });
      }
      if (kind === "device")
        await expect(toast.getByText(warning, { exact: true })).toHaveCount(0);
      const row = page
        .locator('[data-slot="custom-apps-item"]')
        .getByRole("button", { name, exact: true });
      await row.click({ button: "right" });
      const menu = page.getByRole("menu");
      await expect(
        menu.getByRole("menuitem", { name: "Plugin details", exact: true }),
      ).toBeVisible();
      await expect(
        menu.getByRole("menuitem", { name: /pin to app list/i }),
      ).toHaveCount(0);
      await page.keyboard.press("Escape");
      await row.click();
      const overview = page.locator('[data-slot="plugin-details-screen"]');
      await expect(
        overview.getByText("Entry points", { exact: true }),
      ).toBeVisible();
      if (kind === "device")
        await expect(overview.getByText(warning, { exact: true })).toHaveCount(
          0,
        );
      else
        await expect(
          overview.getByText(warning, { exact: true }),
        ).toBeVisible();
      if (kind === "server")
        await page.screenshot({ path: info.outputPath("server-overview.png") });
      if (kind === "device") {
        const me = await invoke(member.request, accountCommands.getSession, {});
        const cookies = (await member.cookies(workspaceURL))
          .map((c) => c.name + "=" + c.value)
          .join("; ");
        await runtime.parent({
          type: "bind",
          workspaceId: me.workspace.id,
          accountId: me.member.id,
          serverOrigin: workspaceURL,
          sessionCookie: cookies,
        });
        sidecar = await listen(workspaceURL, (name, input) =>
          runtime.command(name, input),
        );
        const device = await member.newPage();
        await device.addInitScript((discovery) => {
          if (window === window.top)
            Object.defineProperty(window, "workSystemLocal", {
              value: {
                discovery: async () => discovery,
                chooseFolder: async () => null,
              },
            });
        }, sidecar.discovery);
        await device.goto(
          "/#/plugin-details/" +
            encodeURIComponent(JSON.stringify(["installed", added.id])),
        );
        const deviceOverview = device.locator(
          '[data-slot="plugin-details-screen"]',
        );
        await expect(
          deviceOverview.getByText(warning, { exact: true }),
        ).toHaveCount(0);
        await device
          .getByRole("button", {
            name: "Review device permission",
            exact: true,
          })
          .click();
        const approval = device.waitForResponse(
          (r) =>
            r.url().endsWith("/local.plugin.allow") &&
            r.request().method() === "POST",
        );
        await device
          .getByRole("button", { name: "Allow", exact: true })
          .click();
        expect(await (await approval).json()).toMatchObject({
          globalStatus: "absent",
          releaseId: added.activeReleaseId,
        });
        await expect(
          deviceOverview.getByText(warning, { exact: true }),
        ).toBeVisible();
        await expect(overview.getByText(warning, { exact: true })).toHaveCount(
          0,
        );
        await device.screenshot({
          path: info.outputPath("device-overview.png"),
        });
      }
    }
  } finally {
    await member.close();
    await owner.close();
    if (sidecar) {
      sidecar.server.closeAllConnections();
      await new Promise<void>((resolve) =>
        sidecar?.server.close(() => resolve()),
      );
    }
    await runtime.shutdown();
    if (previousDir === undefined)
      delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = previousDir;
  }
});
