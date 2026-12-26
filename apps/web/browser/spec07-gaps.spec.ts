import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { conversationCommands } from "@work-system/protocol/conversations";
import { pluginCommands as c } from "@work-system/protocol/plugins";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { chooseOpenPlacement } from "./open-placement-menu";
import { mockPluginDirectory } from "./plugin-install";

const EVIDENCE_DIR = process.env.SPEC07_EVIDENCE_DIR;

async function makeServerPluginZip(
  dir: string,
  runOn: "device" | "server" = "device",
  name = "spec07-demo",
  displayName = "Spec 07 Demo",
) {
  await mkdir(dir, { recursive: true });
  const serverScript = `import { createInterface } from "node:readline";
if (process.env.API_TOKEN !== "valid-token" && process.env.API_TOKEN !== "rotated-token") {
  process.stderr.write("missing token\\n");
  process.exit(1);
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line);
  if (id === undefined) continue;
  let result = {};
  if (method === "initialize") {
    result = { protocolVersion: "2025-11-25", serverInfo: { name: "spec07-demo", version: "1.0.0" }, capabilities: { tools: {}, resources: {} } };
  } else if (method === "tools/list") {
    result = {
      tools: [
        {
          name: "home",
          title: "Open home",
          description: "Opens the demo home screen.",
          annotations: { readOnlyHint: true },
          inputSchema: { type: "object" },
          _meta: {
            ui: { resourceUri: "ui://demo/home.html", visibility: ["app", "model"] },
            "openai/ui": { entrypoints: [{ type: "global" }] },
          },
        },
      ],
    };
  } else if (method === "resources/read") {
    result = {
      contents: [
        {
          uri: "ui://demo/home.html",
          mimeType: "text/html;profile=mcp-app",
          text: "<!doctype html><main>Spec 07 Demo</main>",
          _meta: { ui: { csp: { connectDomains: ["https://api.example.test"] } } },
        },
      ],
    };
  } else if (method === "tools/call") {
    result = { content: [], structuredContent: { ok: true } };
  }
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
}
`;
  await mkdir(join(dir, "skills", "demo"), { recursive: true });
  await writeFile(
    join(dir, "plugin.json"),
    JSON.stringify({
      name,
      version: "1.0.0",
      description: "Spec 07 verification plugin",
      interface: { displayName },
      extensions: { "work-system": { runOn } },
      mcpServers: {
        demo: {
          command: "node",
          args: ["server.mjs"],
          env: { API_TOKEN: "" },
        },
      },
    }),
  );
  await writeFile(join(dir, "server.mjs"), serverScript);
  await writeFile(join(dir, "skills", "demo", "SKILL.md"), "# Demo skill\n");
  return execFileSync(
    "zip",
    ["-q", "-r", "-", "plugin.json", "server.mjs", "skills"],
    { cwd: dir },
  );
}

async function shot(page: Page, name: string) {
  if (!EVIDENCE_DIR) return;
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({
    animations: "disabled",
    path: join(EVIDENCE_DIR, `${name}.png`),
  });
}

test("Spec 07 UI: PluginDetailsScreen (Overview/Releases/Settings/RunOn/Secrets/Restart), Built-in details, PX-19 unavailable serverPlugins, and 1424/710/480/floating/drawer captures", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    await mockPluginDirectory(owner);
    const zipBytes = await makeServerPluginZip(
      join(workspaceDataDir, "spec07-demo-zip"),
      "device",
    );

    const page = await owner.newPage();
    await page.setViewportSize({ width: 1424, height: 900 });
    await page.goto("/");
    await page
      .getByRole("button", { name: "Custom Apps", exact: true })
      .click();
    await page.getByRole("button", { name: "Add plugin", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("tab", { name: "Package", exact: true }).click();
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      dialog.getByRole("button", { name: "Choose file" }).click(),
    ]);
    await chooser.setFiles({
      name: "spec07-demo.zip",
      mimeType: "application/zip",
      buffer: zipBytes,
    });
    await dialog.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(
      dialog.getByRole("heading", { name: "Add Spec 07 Demo" }),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    await expect(dialog).toBeHidden();

    // Open Plugin Details for Spec 07 Demo
    const row = page
      .locator('[data-slot="custom-apps-item"]')
      .getByRole("button", { name: "Spec 07 Demo", exact: true });
    await row.click({ button: "right" });
    await page
      .getByRole("menuitem", { name: "Plugin details", exact: true })
      .click();

    await expect(
      page.locator('[data-slot="plugin-details-screen"]'),
    ).toBeVisible();
    await expect(page.getByRole("tab", { name: "Overview" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Releases" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Settings" })).toBeVisible();

    // Switch to Settings tab and move device -> server via plugin.setRunOn
    await page.getByRole("tab", { name: "Settings", exact: true }).click();
    await page.getByRole("radio", { name: "Workspace server" }).click();
    const confirmDialog = page.getByRole("alertdialog");
    await expect(
      confirmDialog.getByText("Run Spec 07 Demo on Workspace server?"),
    ).toBeVisible();
    await confirmDialog.getByLabel("API_TOKEN").fill("valid-token");
    await confirmDialog
      .getByRole("button", { name: "Change", exact: true })
      .click();
    await expect(confirmDialog).toBeHidden();

    // Verify Overview now displays inspected Tools (with Read-only), Skills, and Network access
    await page.getByRole("tab", { name: "Overview", exact: true }).click();
    await expect(page.getByText("Tools", { exact: true })).toBeVisible();
    await expect(page.getByText(/Open home/)).toBeVisible();
    await expect(page.getByText("Read-only", { exact: true })).toBeVisible();
    await expect(page.getByText("Skills", { exact: true })).toBeVisible();
    await expect(
      page.getByText("https://api.example.test", { exact: true }),
    ).toBeVisible();

    // Capture Overview at 1424 light
    await shot(page, "01-plugin-details-overview-1424-light");

    // Check Releases tab
    await page.getByRole("tab", { name: "Releases", exact: true }).click();
    await expect(page.getByText("v1.0.0", { exact: true })).toBeVisible();
    await expect(page.getByText("Active", { exact: true })).toBeVisible();

    // Check Settings tab: Environment variables Change dialog + Restart via header More menu
    await page.getByRole("tab", { name: "Settings", exact: true }).click();
    await expect(
      page.getByText("Environment variables", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Change", exact: true }).click();
    const secretDialog = page.getByRole("dialog", { name: "Change API_TOKEN" });
    await secretDialog.getByLabel("API_TOKEN").fill("rotated-token");
    await secretDialog
      .getByRole("button", { name: "Save", exact: true })
      .click();
    await expect(secretDialog).toBeHidden();

    // Capture Settings at 1424, 710, 480 light
    await shot(page, "02-plugin-details-settings-1424-light");
    await page.setViewportSize({ width: 710, height: 900 });
    await shot(page, "03-plugin-details-settings-710-light");
    await page.setViewportSize({ width: 480, height: 900 });
    await shot(page, "04-plugin-details-settings-480-light");
    await page.setViewportSize({ width: 1424, height: 900 });

    // Open in floating tab and Drawer tab for layout captures
    const listed = await invoke(owner.request, c.list, {});
    const installed = listed.plugins.find((p) => p.name === "spec07-demo");
    if (!installed) throw new Error("spec07-demo not found");
    expect(installed.runOn).toBe("server");
    const detailsPath =
      "/#/plugin-details/" +
      encodeURIComponent(JSON.stringify(["installed", installed.id]));

    // Trigger floating tab via Custom Apps item Shift/Cmd or right-click Open in drawer/floating
    await page.goto(detailsPath);
    await expect(
      page.locator('[data-slot="plugin-details-screen"]'),
    ).toBeVisible();
    // Restart via header More menu
    await page.getByRole("button", { name: "More", exact: true }).click();
    const restartResp = page.waitForResponse((r) =>
      r.url().endsWith("/api/commands/plugin.restart"),
    );
    await page.getByRole("menuitem", { name: "Restart", exact: true }).click();
    expect((await restartResp).ok()).toBe(true);

    // Built-in Markdown details + Built-in badge (open via sidebar context menu)
    const mdRow = page
      .locator('[data-slot="custom-apps-item"]')
      .getByRole("button", { name: "Markdown", exact: true });
    await mdRow.click({ button: "right" });
    await page
      .getByRole("menuitem", { name: "Plugin details", exact: true })
      .click();
    await expect(
      page
        .locator('[data-slot="plugin-details-head"]')
        .getByText("Built-in", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Built into Work System", { exact: true }),
    ).toBeVisible();
    await shot(page, "05-builtin-markdown-details-1424-light");

    // Open Markdown Global in Floating tab via Custom Apps context menu (S-91)
    await mdRow.click({ button: "right" });
    await chooseOpenPlacement(page, "Floating tab");
    const floatingDialog = page.locator('[data-slot="floating-tab-dialog"]');
    await expect(floatingDialog).toBeVisible();
    await expect(
      floatingDialog
        .frameLocator('iframe[title="Markdown"]')
        .frameLocator('iframe[title="Plugin content"]')
        .getByText("No Markdown files yet"),
    ).toBeVisible({ timeout: 15000 });
    await shot(page, "06-plugin-floating-1424-light");
    await floatingDialog
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await expect(floatingDialog).toBeHidden();

    // PX-19: Simulate serverPlugins.available === false on plugin.list & plugin.get
    const unavailableReason =
      "Server plugins require the official Docker Compose deployment on Linux.";
    const px19Page = await owner.newPage();
    await px19Page.setViewportSize({ width: 1424, height: 900 });
    await px19Page.route("**/api/commands/plugin.list", async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      json.serverPlugins = { available: false, reason: unavailableReason };
      await route.fulfill({ response, json });
    });
    await px19Page.route("**/api/commands/plugin.get", async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      json.serverPlugins = { available: false, reason: unavailableReason };
      await route.fulfill({ response, json });
    });
    await px19Page.goto(detailsPath);
    await px19Page.getByRole("tab", { name: "Settings", exact: true }).click();
    const settingsRunOn = px19Page.locator('[data-slot="run-on-field"]');
    await expect(settingsRunOn.getByText(unavailableReason)).toBeVisible();
    await expect(
      settingsRunOn.getByRole("radio", { name: "Workspace server" }),
    ).toBeChecked();
    await expect(
      settingsRunOn.getByRole("radio", { name: "Workspace server" }),
    ).toBeDisabled();
    await expect(
      settingsRunOn.getByRole("radio", { name: "Each member's computer" }),
    ).toBeEnabled();
    await expect(
      px19Page.getByText("Workspace server unavailable"),
    ).toHaveCount(0);
    await shot(px19Page, "07-px19-settings-unavailable-1424-light");

    // Also check Add Plugin dialog defaults to device even for a runOn:"server" manifest
    const serverManifestZip = await makeServerPluginZip(
      join(workspaceDataDir, "spec07-server-default-zip"),
      "server",
      "spec07-server-demo",
      "Spec 07 Server Demo",
    );
    await px19Page
      .getByRole("navigation", { name: "Apps" })
      .getByRole("button", { name: "Custom Apps", exact: true })
      .click();
    await px19Page
      .getByRole("button", { name: "Add to Apps", exact: true })
      .click();
    await px19Page
      .getByRole("menuitem", { name: "Add plugin…", exact: true })
      .click();
    const px19Dialog = px19Page.getByRole("dialog");
    await px19Dialog.getByRole("tab", { name: "Package", exact: true }).click();
    const [px19Chooser] = await Promise.all([
      px19Page.waitForEvent("filechooser"),
      px19Dialog.getByRole("button", { name: "Choose file" }).click(),
    ]);
    await px19Chooser.setFiles({
      name: "spec07-server.zip",
      mimeType: "application/zip",
      buffer: serverManifestZip,
    });
    await px19Dialog
      .getByRole("button", { name: "Continue", exact: true })
      .click();
    const addRunOn = px19Dialog.locator('[data-slot="run-on-field"]');
    const deviceRadio = addRunOn.getByRole("radio", {
      name: "Each member's computer",
    });
    const serverRadio = addRunOn.getByRole("radio", {
      name: "Workspace server",
    });
    // Should default to Each member's computer even though manifest had runOn:"server"
    await expect(deviceRadio).toBeChecked();
    await expect(serverRadio).toBeDisabled();
    await expect(addRunOn.getByText(unavailableReason)).toBeVisible();
    await expect(px19Dialog.getByText(/didn't start/)).toHaveCount(0);
    await expect(
      px19Dialog.getByText("Workspace server unavailable"),
    ).toHaveCount(0);
    // Neither mouse nor keyboard can select Workspace server
    await serverRadio.click({ force: true });
    await addRunOn
      .getByText("Workspace server", { exact: true })
      .click({ force: true });
    await expect(deviceRadio).toBeChecked();
    await expect(serverRadio).not.toBeChecked();
    await deviceRadio.focus();
    for (const key of ["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"]) {
      await px19Page.keyboard.press(key);
      await expect(deviceRadio).toBeChecked();
      await expect(deviceRadio).toBeFocused();
      await expect(serverRadio).not.toBeChecked();
    }
    await expect(px19Dialog.getByText(/didn't start/)).toHaveCount(0);
    await shot(px19Page, "08-px19-add-plugin-unavailable-1424-light");
  } finally {
    await member.close();
    await owner.close();
  }
});

test("Spec 07 PB-13 built-in Markdown: unauthorized member sees Private conversation lock chip with stored label hidden while authorized owner sees live thread title", async ({
  browser,
  workspaceURL,
  modelProvider,
}) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const channels = await invoke(
      owner.request,
      conversationCommands.listChannels,
      {},
    );
    const general = channels.find((ch) => ch.name === "general");
    if (!general) throw new Error("Missing #general channel");

    // Owner creates a Private thread AND a Public thread
    const privateThread = await invoke(
      owner.request,
      conversationCommands.createThread,
      {
        channelId: general.id,
        body: "Confidential Q4 budget plan",
        visibility: "private",
      },
    );
    const publicRefThread = await invoke(
      owner.request,
      conversationCommands.createThread,
      {
        channelId: general.id,
        body: "Public Q4 roadmap",
        visibility: "public",
      },
    );

    // Owner uploads a Markdown file referencing both:
    // 1) unconnected Private thread (PB-07/PB-13: Private conversation lock chip, stored label hidden)
    // 2) Public thread with "Private conversation" stored label (PB-12/PB-13: live thread title overrides stored label)
    const mdBytes = Buffer.from(
      `# Notes\n\nSee [Leaked stored label](thread://${privateThread.id}) and [Private conversation](thread://${publicRefThread.id}).\n`,
    );
    const attachmentId = randomUUID();
    await invoke(owner.request, conversationCommands.upload, {
      id: attachmentId,
      name: "private-ref.md",
      size: mdBytes.length,
      offset: 0,
      data: mdBytes.toString("base64"),
    });
    const publicPost = await invoke(
      owner.request,
      conversationCommands.createThread,
      {
        channelId: general.id,
        body: `Attached doc [private-ref.md](attachment://${attachmentId})`,
        visibility: "public",
      },
    );
    const { viewer } = await invoke(owner.request, c.resolveAttachment, {
      attachmentId,
    });
    if (!viewer) throw new Error("Missing built-in markdown viewer");

    // Member joins #general so they can read the public post and its attachment
    await invoke(member.request, conversationCommands.joinChannel, {
      channelId: general.id,
    });
    const threadUrl = `/#/thread/${publicPost.id}`;

    // Member opens attached Markdown: sees Lock + "Private conversation" for private thread, live title for public thread
    const memberPage = await member.newPage();
    await memberPage.setViewportSize({ width: 1424, height: 900 });
    await memberPage.goto(threadUrl);
    const openAttachment = (page: Page) =>
      page
        .getByRole("region", { name: "private-ref.md", exact: true })
        .getByRole("button", { name: "private-ref.md", exact: true });
    const memberAttachment = openAttachment(memberPage);
    await expect(memberAttachment).toBeVisible({ timeout: 15000 });
    await memberAttachment.click();
    const memberGuest = memberPage
      .locator(".ws-pane:visible")
      .last()
      .frameLocator('iframe[title="private-ref.md"]:visible')
      .frameLocator('iframe[title="Plugin content"]');
    await expect(
      memberGuest.getByRole("button", { name: "Private conversation" }),
    ).toBeVisible({ timeout: 15000 });
    await expect(
      memberGuest.getByRole("button", { name: "Public Q4 roadmap" }),
    ).toBeVisible();
    await expect(memberGuest.getByText("Leaked stored label")).toHaveCount(0);
    await expect(
      memberGuest.getByText("Confidential Q4 budget plan"),
    ).toHaveCount(0);
    await shot(memberPage, "09-pb13-private-conversation-member-1424-light");

    // Right-click resolved thread chip inside Markdown iframe (PB-11) -> Open in drawer
    await memberGuest
      .getByRole("button", { name: "Public Q4 roadmap" })
      .click({ button: "right" });
    await chooseOpenPlacement(memberPage, "Drawer");
    const drawer = memberPage.locator('[data-slot="drawer-tab"]');
    await expect(drawer).toBeVisible();
    await expect(
      drawer.getByText("Public Q4 roadmap", { exact: true }).last(),
    ).toBeVisible({ timeout: 15000 });
    await shot(memberPage, "10-pb13-private-conversation-drawer-1424-light");

    // Owner opens attached Markdown: PB-07 still shields unconnected private thread in plugin frame, while public thread shows live title
    const ownerPage = await owner.newPage();
    await ownerPage.setViewportSize({ width: 1424, height: 900 });
    await ownerPage.goto(threadUrl);
    const ownerAttachment = openAttachment(ownerPage);
    await expect(ownerAttachment).toBeVisible({ timeout: 15000 });
    await ownerAttachment.click();
    const ownerGuest = ownerPage
      .locator(".ws-pane:visible")
      .last()
      .frameLocator('iframe[title="private-ref.md"]:visible')
      .frameLocator('iframe[title="Plugin content"]');
    await expect(
      ownerGuest.getByRole("button", { name: "Private conversation" }),
    ).toBeVisible({ timeout: 15000 });
    await expect(
      ownerGuest.getByRole("button", { name: "Public Q4 roadmap" }),
    ).toBeVisible();
    await expect(ownerGuest.getByText("Leaked stored label")).toHaveCount(0);
    await shot(ownerPage, "11-pb13-resolved-thread-owner-1424-light");
  } finally {
    await member.close();
    await owner.close();
  }
});
